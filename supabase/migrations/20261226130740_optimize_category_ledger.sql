do $indexes$
declare
  spec record;
  ddl text;
  existing regclass;
begin
  set local lock_timeout = '2s';
  -- Serialize index DDL while allowing writes when both indexes were prebuilt concurrently.
  lock table public.transactions in share update exclusive mode;

  -- Keep large labels writable by indexing just their owner when the key would be oversized.
  for spec in select * from (values
    ('transactions_user_category_ledger_idx',
     '(user_id, category) WHERE (octet_length(category) <= (2000 - octet_length(user_id)))'),
    ('transactions_oversized_category_owner_idx',
     '(user_id) WHERE (octet_length(category) > (2000 - octet_length(user_id)))')
  ) as indexes(name, definition) loop
    ddl := format('CREATE INDEX %I ON public.transactions USING btree %s', spec.name, spec.definition);
    existing := to_regclass(format('public.%I', spec.name));
    if existing is null then
      execute ddl;
    elsif not exists (
      select 1 from pg_index where indexrelid = existing and indisvalid and indisready and indislive
        and pg_get_indexdef(indexrelid) = ddl
    ) then
      raise exception 'Invalid or mismatched prebuilt index public.%', spec.name
        using errcode = '55000', hint = 'Inspect the existing object and repair the index before retrying.';
    end if;
  end loop;
end;
$indexes$;

create or replace function public.get_transaction_ledger(
  p_filters jsonb default '{}'::jsonb,
  p_page integer default 1,
  p_page_size integer default 50
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $function$
declare
  sort_expression text;
  sort_direction text;
  owner_id text := (select auth.jwt() ->> 'sub');
  category_filters text[] := coalesce(array(select jsonb_array_elements_text(p_filters -> 'categories')), '{}'::text[]);
  category_predicate text := $predicate$
    cardinality($4) = 0 or t.category = any($4)
    or regexp_replace(lower(t.category), '\s+', '-', 'g') = any($4)
  $predicate$;
  label_limit constant integer := 128;
  matching_labels text[];
  result jsonb;
begin
  sort_expression := case p_filters ->> 'sort'
    when 'amount' then 'amount'
    when 'merchant' then 'lower(merchant)'
    else 'date'
  end;
  sort_direction := case p_filters ->> 'order' when 'asc' then 'asc' else 'desc' end;

  -- Selective date, account, amount and search filters already narrow the scan.
  if cardinality(category_filters) > 0
    and p_filters ->> 'from' is null and p_filters ->> 'to' is null
    and p_filters ->> 'min' is null and p_filters ->> 'max' is null
    and coalesce(p_filters ->> 'search', '') = ''
    and coalesce(jsonb_array_length(p_filters -> 'accounts'), 0) = 0
    and not exists (
      select 1 from public.transactions
      where user_id = owner_id and octet_length(category) > 2000 - octet_length(user_id)
    )
  then
    -- Seek past duplicates to bound discovery to 129 index probes, even before vacuum.
    with recursive spellings(category, n) as (
      (select category, 1 from public.transactions
       where user_id = owner_id and octet_length(category) <= 2000 - octet_length(user_id)
       order by category limit 1)
      union all
      select following.category, s.n + 1 from spellings s
      cross join lateral (
        select t.category from public.transactions t
        where t.user_id = owner_id and octet_length(t.category) <= 2000 - octet_length(t.user_id)
          and t.category > s.category
        order by t.category limit 1
      ) following
      where s.n <= label_limit
    )
    select case when count(*) <= label_limit then coalesce(
      array_agg(category) filter (where category = any(category_filters)
        or regexp_replace(lower(category), '\s+', '-', 'g') = any(category_filters)),
      '{}'::text[])
    end into matching_labels
    from spellings;

    if matching_labels is not null then
      category_filters := matching_labels;
      category_predicate := 'octet_length(category) <= 2000 - octet_length(user_id) and t.category = any($4)';
    end if;
  end if;

  execute format($query$
    with filtered as not materialized (
      select t.*
      from public.transactions t
      where t.user_id = $1
        and ($2 = ''
          or position(lower($2) in lower(coalesce(t.merchant, ''))) > 0
          or position(lower($2) in lower(coalesce(t.category, ''))) > 0
          or position(lower($2) in lower(coalesce(t.notes, ''))) > 0)
        and (cardinality($3) = 0
          or t.account_type_id = any(array(
            select case when account ~ '^[0-9]{1,10}$' then
              case when account::bigint <= 2147483647 then account::integer end
            end from unnest($3) account
          ))
          or (t.account_type_id is null and '__unassigned__' = any($3)))
        and (%s)
        and ($5 is null or t.date >= $5)
        and ($6 is null or t.date <= $6)
        and ($7 is null or t.amount >= $7)
        and ($8 is null or t.amount <= $8)
    ), totals as (
      select count(*) as total_count,
        coalesce(sum(amount) filter (where transaction_type = 'incoming'
          and case when incoming_subtype in ('income', 'reimbursement')
            then incoming_subtype = 'income'
            else category is distinct from 'expense-reimbursement' end), 0) as income,
        coalesce(sum(coalesce(spending_amount, amount)) filter (
          where transaction_type = 'outgoing'), 0) as spending,
        coalesce(max(amount) filter (where transaction_type = 'incoming'
          and case when incoming_subtype in ('income', 'reimbursement')
            then incoming_subtype = 'income'
            else category is distinct from 'expense-reimbursement' end), 0) as largest_income,
        coalesce(max(coalesce(spending_amount, amount)) filter (
          where transaction_type = 'outgoing'), 0) as largest_expense
      from filtered
    ), pagination as (
      select least($9, greatest(1, ceil(total_count::numeric / $10)::integer)) as page
      from totals
    ), page_rows as (
      select * from filtered
      order by %s %s nulls last, created_at desc nulls last, id desc
      limit $10 offset ((select page from pagination) - 1)::bigint * $10
    )
    select jsonb_build_object(
      'transactions', coalesce((select jsonb_agg(to_jsonb(page_rows)
        order by %s %s nulls last, created_at desc nulls last, id desc) from page_rows), '[]'::jsonb),
      'page', (select page from pagination),
      'pageSize', $10,
      'totalCount', total_count,
      'summary', jsonb_build_object(
        'totalTransactions', total_count,
        'totalIncome', income,
        'totalSpending', spending,
        'largestIncome', largest_income,
        'largestExpense', largest_expense,
        'averageTransaction', case when total_count = 0 then 0 else (income + spending) / total_count end,
        'net', income - spending
      )
    ) from totals
  $query$, category_predicate, sort_expression, sort_direction, sort_expression, sort_direction)
  into result
  using owner_id,
    left(coalesce(p_filters ->> 'search', ''), 500),
    coalesce(array(select jsonb_array_elements_text(p_filters -> 'accounts')), '{}'::text[]),
    category_filters,
    (p_filters ->> 'from')::date,
    (p_filters ->> 'to')::date,
    (p_filters ->> 'min')::numeric,
    (p_filters ->> 'max')::numeric,
    greatest(1, least(coalesce(p_page, 1), 1000000)),
    greatest(1, least(coalesce(p_page_size, 50), 100));

  return result;
end;
$function$;
