-- One JSON value keeps PostgREST's row cap outside the per-user list and its aggregates.
create function public.get_trip_list_summaries()
returns json
language sql stable security invoker
set search_path = ''
as $$
  select coalesce(json_agg(summary order by created_at desc nulls first, id), '[]'::json)
  from (
    select t.id, t.user_id, t.name, t.start_date, t.end_date, t.created_at, t.updated_at,
      coalesce(sum(coalesce(tx.spending_amount, tx.amount)), 0) as total_spend,
      count(tx.id) as transaction_count,
      greatest(0, max(coalesce(tx.spending_amount, tx.amount))) as largest_expense,
      coalesce(t.end_date - t.start_date + 1, count(distinct tx.date)) as days
    from public.trips t
    left join public.trip_transactions link
      on t.id > 0 and link.user_id = t.user_id and link.trip_id = t.id
    left join public.transactions tx
      on tx.user_id = t.user_id and tx.id = link.transaction_id and tx.transaction_type = 'outgoing'
    where t.user_id = (select auth.jwt() ->> 'sub')
    group by t.id
  ) summary
$$;

revoke all on function public.get_trip_list_summaries() from public, anon;
grant execute on function public.get_trip_list_summaries() to authenticated;

notify pgrst, 'reload schema';
