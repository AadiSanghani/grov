-- One statement keeps openings, in-window changes and account categories at one snapshot.
create function public.get_net_worth_history(p_start date, p_end date, p_granularity text)
returns jsonb
language sql stable security invoker
set search_path = ''
as $$
  with accounts as (
    -- Archived accounts continue to contribute to historical totals.
    select id, category from public.account_types
    where user_id = (select auth.jwt() ->> 'sub')
  ), balances as (
    -- A backward (account_id, date) index probe needs only the latest opening.
    select a.id as account_id, null::date as date, opening.balance_amount
    from accounts a
    cross join lateral (
      select b.balance_amount from public.account_daily_balances b
      where b.account_id = a.id and b.user_id = (select auth.jwt() ->> 'sub')
        and b.date < p_start
      order by b.date desc limit 1
    ) opening
    union all
    select b.account_id, b.date, b.balance_amount from public.account_daily_balances b
    where b.user_id = (select auth.jwt() ->> 'sub') and b.date between p_start and p_end
  ), changes as (
    select account_id, date, balance_amount - lag(balance_amount, 1, 0::numeric)
      over (partition by account_id order by date nulls first) as delta
    from balances
  ), periods as (
    select to_char(c.date::timestamp, case when p_granularity = 'monthly' then 'YYYY-MM' else 'YYYY-MM-DD' end) as date,
      sum(case when a.category = 'asset' then c.delta else 0 end) as asset_delta,
      sum(case when a.category = 'liability' then c.delta else 0 end) as liability_delta
    from changes c left join accounts a on a.id = c.account_id
    group by 1
  ), totals as (
    select date, sum(asset_delta) over w as total_assets, sum(liability_delta) over w as total_liabilities
    from periods window w as (order by date nulls first)
  )
  -- The NULL period seeds the totals but never creates a chart point.
  select coalesce(jsonb_agg(jsonb_build_object('date', date, 'total_assets', total_assets,
    'total_liabilities', total_liabilities, 'net_worth', total_assets - total_liabilities)
    order by date), '[]'::jsonb)
  from totals where date is not null;
$$;

revoke all on function public.get_net_worth_history(date, date, text) from public, anon;
grant execute on function public.get_net_worth_history(date, date, text) to authenticated;
