// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { getTripsWithMetrics } from '@/lib/trips'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/ssr/client', () => ({ createServerSupabaseClient: () => ({ rpc }) }))
vi.mock('server-only', () => ({}))
vi.mock('@clerk/nextjs/server', () => ({ auth: async () => ({ userId: 'alice' }) }))

let db: PGlite
async function list() {
  return (await db.query<{ result: { id: number; name: string; total_spend: number }[] }>(
    'select public.get_trip_list_summaries() as result',
  )).rows[0].result
}

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role authenticated;
    create role anon;
    create schema auth;
    create function auth.jwt() returns jsonb language sql stable as
      $$ select current_setting('request.jwt.claims')::jsonb $$;
    create table transactions (
      id bigint primary key, user_id text not null, transaction_type text,
      amount numeric, spending_amount numeric, date date not null, account_type_id bigint
    );
    alter table transactions enable row level security;
    create policy owner_only on transactions for select using (user_id = (auth.jwt()->>'sub'));
  `)
  for (const migration of ['20260216000000_add_trips', '20260509000000_add_trip_shared_ledger', '20261226125419_trip_list_summaries']) {
    await db.exec(await readFile(new URL(`../supabase/migrations/${migration}.sql`, import.meta.url), 'utf8'))
  }
  await db.exec(`
    grant usage on schema auth to authenticated;
    grant select on trips, trip_transactions, transactions to authenticated;
    insert into trips (id, user_id, name, start_date, end_date, created_at) values
      (1, 'alice', 'Dated', '2026-03-07', '2026-03-09', null),
      (2, 'alice', 'Open-ended', '2026-03-07', null, '2026-01-01'),
      (3, 'alice', 'Empty', null, null, '2026-01-01'),
      (4, 'bob', 'Private', null, null, null);
    insert into transactions (id,user_id,transaction_type,amount,spending_amount,date,affects_balance,trip_id) values
      (1,'alice','outgoing',60.50,20.20,'2026-03-07',false,1),
      (2,'alice','outgoing',10,null,'2026-03-07',false,1),
      (3,'alice','outgoing',9,0,'2026-03-09',false,1),
      (4,'alice','incoming',8,null,'2026-03-11',false,1),
      (5,'alice','transfer',300,null,'2026-03-12',false,1),
      (6,'alice','outgoing',100,null,'2026-03-12',false,1),
      (7,'bob','outgoing',1000,null,'2026-03-12',false,4),
      (8,'alice','outgoing',500,null,'2026-03-12',false,null);
    insert into trip_transactions (user_id, trip_id, transaction_id)
      select 'alice', trip, tx from generate_series(1,2) trip, generate_series(1,5) tx;
    insert into trip_transactions (user_id, trip_id, transaction_id) values
      ('bob',4,7), ('alice',1,7), ('bob',1,8), ('alice',4,8);
    insert into trip_shared_entries (user_id,trip_id,transaction_id,entry_kind,date,description,
      splitwise_category,grov_category,total_cost,currency,self_share) values
      ('alice',1,1,'expense','2026-03-07','Dinner','Food','food',60.50,'CAD',20.20),
      ('alice',1,2,'expense','2026-03-07','Taxi','Travel','travel',10,'USD',10),
      ('alice',1,null,'expense','2026-03-07','Unposted','Travel','travel',900,'EUR',900);
    set role authenticated;
    set request.jwt.claims = '{"sub":"alice"}';
  `)
  rpc.mockImplementation(async (name: string) => {
    expect(name).toBe('get_trip_list_summaries')
    return { data: await list(), error: null, count: 1 }
  })
}, 20000)

afterAll(async () => { await db?.close() })

it('keeps list ordering, linked outgoing spending, split overrides and both day denominators', async () => {
  const trips = await getTripsWithMetrics()
  expect(trips.map(t => t.name)).toEqual(['Dated', 'Open-ended', 'Empty'])
  expect(trips.map(t => t.metrics)).toEqual([
    { totalSpend: 30.2, transactionCount: 3, largestExpense: 20.2, avgPerDay: 30.2 / 3 },
    { totalSpend: 30.2, transactionCount: 3, largestExpense: 20.2, avgPerDay: 30.2 / 2 },
    { totalSpend: 0, transactionCount: 0, largestExpense: 0, avgPerDay: 0 },
  ])
})

it('keeps a legacy nonpositive trip in the list with zero linked spend', async () => {
  await db.exec(`begin; reset role;
    insert into trips (id,user_id,name) values (0,'alice','Legacy');
    insert into trip_transactions (user_id,trip_id,transaction_id) values ('alice',0,1);
    set role authenticated`)
  try {
    const legacy = (await getTripsWithMetrics()).find(t => t.id === '0')
    expect(legacy?.metrics).toEqual({ totalSpend: 0, transactionCount: 0, largestExpense: 0, avgPerDay: 0 })
  } finally { await db.exec('rollback') }
})

it('reflects unlinking even while the transaction still has a trip_id and a shared entry', async () => {
  await db.exec('begin; reset role; delete from trip_transactions where trip_id=1 and transaction_id=1; set role authenticated')
  try {
    expect((await getTripsWithMetrics())[0].metrics).toMatchObject({ totalSpend: 10, transactionCount: 2 })
  } finally { await db.exec('rollback') }
})

it('restricts the list and all joins by owner, including with RLS bypassed', async () => {
  await db.exec('begin')
  try {
    await db.exec('reset role')
    expect((await list())[0].total_spend).toBe(30.2)
    await db.exec(`set role authenticated; set request.jwt.claims = '{"sub":"bob"}'`)
    const bob = await list()
    expect(bob.map(t => t.name)).toEqual(['Private'])
    expect(bob[0].total_spend).toBe(1000)
    await db.exec(`set request.jwt.claims = '{}'`)
    expect(await list()).toEqual([])
    await db.exec('set role anon')
    await expect(list()).rejects.toThrow(/permission denied/)
  } finally { await db.exec('rollback') }
})

it('keeps trips and linked expenses past the API row cap in one scalar result', async () => {
  await db.exec(`begin; reset role;
    insert into trips (id,user_id,name) select i,'alice','Extra' from generate_series(10,1210) i;
    insert into transactions (id,user_id,transaction_type,amount,date,affects_balance)
      select i,'alice','outgoing',10,'2026-02-01',false from generate_series(10,2509) i;
    insert into trip_transactions (user_id,trip_id,transaction_id)
      select 'alice',1210,i from generate_series(10,2509) i;
    set role authenticated`)
  try {
    const trips = await getTripsWithMetrics()
    expect(trips).toHaveLength(1204)
    expect(trips.find(t => t.id === '1210')?.metrics).toEqual({
      totalSpend: 25000, transactionCount: 2500, largestExpense: 10, avgPerDay: 25000,
    })
  } finally { await db.exec('rollback') }
})

it('rejects a failed or missing RPC result instead of displaying a partial list', async () => {
  rpc.mockResolvedValueOnce({ error: new Error('fetch failed'), data: [] })
  await expect(getTripsWithMetrics()).rejects.toThrow('fetch failed')
  rpc.mockResolvedValueOnce({ error: null, data: null })
  await expect(getTripsWithMetrics()).rejects.toThrow('Invalid trip summaries')
})

it('recovers complete totals after installing the migration on an older schema', async () => {
  const migration = await readFile(new URL('../supabase/migrations/20261226125419_trip_list_summaries.sql', import.meta.url), 'utf8')
  await db.exec('reset role; drop function public.get_trip_list_summaries(); set role authenticated')
  try {
    await expect(getTripsWithMetrics()).rejects.toMatchObject({ code: '42883' })
  } finally {
    await db.exec('reset role')
    await db.exec(migration)
    await db.exec('set role authenticated')
  }
  expect((await getTripsWithMetrics()).map(t => t.metrics.totalSpend)).toEqual([30.2, 30.2, 0])
})
