create function public.get_dashboard_spending(p_month_ends date[])
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  with windows as (
    select month_end - (extract(day from month_end)::int - 1) as month_start,
      max(month_end) as month_end
    from unnest(p_month_ends) as ends(month_end)
    group by 1
  ), totals as (
    select t.date, coalesce(nullif(t.category, ''), 'uncategorized') as category,
      sum(coalesce(t.spending_amount, t.amount)) as amount
    from windows w
    join public.transactions t on t.date between w.month_start and w.month_end
    where t.user_id = (select auth.jwt() ->> 'sub')
      and t.transaction_type = 'outgoing'
    group by 1, 2
  )
  select coalesce(jsonb_agg(to_jsonb(totals)), '[]'::jsonb) from totals;
$$;

revoke all on function public.get_dashboard_spending(date[]) from public, anon;
grant execute on function public.get_dashboard_spending(date[]) to authenticated;
