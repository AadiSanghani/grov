import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

export async function openNetWorthDatabase() {
  const db = await PGlite.create()
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    create function auth.jwt() returns jsonb language sql stable as
      $$ select current_setting('request.jwt.claims', true)::jsonb $$;
    create table account_types (id bigint primary key, user_id text, account_type text, is_archived boolean default false);
    create table transactions (transaction_type text);
    alter table account_types enable row level security;
    create policy own_accounts on account_types for select using (user_id = (auth.jwt() ->> 'sub'));
  `)
  for (const migration of [
    '20260126024517_add_category_column_and_balance_history',
    '20261226124917_net_worth_history_window',
  ]) {
    await db.exec(await readFile(new URL(`../../supabase/migrations/${migration}.sql`, import.meta.url), 'utf8'))
  }
  await db.exec(`
    grant usage on schema auth to authenticated;
    grant select on account_types, account_daily_balances to authenticated;
  `)
  return db
}

export async function seedDailyHistory(db, accounts, days) {
  await db.query(`insert into account_types (id, user_id, category)
    select id, 'waterfall-fixture', case when id % 4 = 0 then 'liability' else 'asset' end
    from generate_series(1, $1::int) id`, [accounts])
  await db.query(`insert into account_daily_balances (user_id, account_id, date, balance_amount)
    select a.user_id, a.id, date '2026-12-27' - $1::int + day, 100 * a.id + day
    from generate_series(0, $1::int - 1) day cross join account_types a`, [days])
  await db.exec('analyze account_types; analyze account_daily_balances')
}

export const historyQuery = 'select public.get_net_worth_history($1, $2, $3) as points'
