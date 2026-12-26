// @vitest-environment node
import { afterAll, beforeAll, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import type { NetWorthDataPoint } from '../lib/types'
import { historyQuery, openNetWorthDatabase, seedDailyHistory } from './fixtures/net-worth-db.mjs'

let db: PGlite

async function history(start: string, end: string, granularity = 'daily') {
  const { rows } = await db.query<{ points: NetWorthDataPoint[] }>(historyQuery, [start, end, granularity])
  return rows[0].points
}

function point(date: string, total_assets: number, total_liabilities: number) {
  return { date, total_assets, total_liabilities, net_worth: +(total_assets - total_liabilities).toFixed(2) }
}

beforeAll(async () => {
  db = await openNetWorthDatabase()
  await seedDailyHistory(db, 25, 2000)
  await db.exec(`
    insert into account_types (id, user_id, category, is_archived) values
      (101, 'alice', 'asset', false), (102, 'alice', 'liability', false), (103, 'alice', 'asset', true),
      (104, 'bob', 'asset', false);
    insert into account_daily_balances (user_id, account_id, date, balance_amount) values
      ('alice', 101, '2025-01-01', 1000.01), ('alice', 101, '2025-01-02', 20.10),
      ('alice', 102, '2025-01-02', 30.50), ('alice', 103, '2025-01-09', 0.20),
      ('alice', 101, '2025-01-10', 0.10), ('alice', 102, '2025-01-10', 0),
      ('alice', 101, '2025-01-31', -25.75), ('alice', 102, '2025-03-05', -10.50),
      ('alice', 103, '2025-03-05', 2.25), ('alice', 101, '2025-03-06', 95),
      ('alice', 104, '2025-01-20', 1000000);
    insert into account_types (id, user_id, category) select id, 'many', 'asset' from generate_series(1000, 2036) id;
    insert into account_daily_balances (user_id, account_id, date, balance_amount)
      select 'many', id, '2025-01-01', 1 from generate_series(1000, 2036) id;
    set role authenticated;
    set request.jwt.claims = '{"sub":"alice"}';
  `)
}, 30000)

afterAll(async () => { await db?.close() })

it('carries the latest opening, includes archives and ties, and emits only recorded dates', async () => {
  const daily = await history('2025-01-10', '2025-03-05')
  expect(daily).toEqual([
    point('2025-01-10', 0.30, 0),
    // A visible balance with no visible account still supplies a date.
    point('2025-01-20', 0.30, 0),
    point('2025-01-31', -25.55, 0),
    point('2025-03-05', -23.50, -10.50),
  ])
  expect(await history('2025-01-10', '2025-03-05', 'monthly')).toEqual([
    { ...daily[2], date: '2025-01' }, { ...daily[3], date: '2025-03' },
  ])
  expect(await history('2025-02-01', '2025-02-28')).toEqual([])
  expect(await history('2025-01-01', '2025-01-01')).toEqual([point('2025-01-01', 1000.01, 0)])
  expect(await history('2020-01-01', '2020-02-01')).toEqual([])
})

it('returns every daily point beyond a 1,000-row API cap as one scalar under the caller role', async () => {
  try {
    await db.exec(`set request.jwt.claims = '{"sub":"waterfall-fixture"}'`)
    const points = await history('2020-01-01', '2026-12-26')
    expect(points).toHaveLength(2000)
    // All 25 accounts change together each day, including all six liabilities.
    for (const [day, p] of points.entries()) {
      const date = new Date(Date.UTC(2026, 11, 27 - 2000 + day)).toISOString().slice(0, 10)
      expect(p).toEqual(point(date, 24100 + 19 * day, 8400 + 6 * day))
    }
    await db.exec(`set request.jwt.claims = '{"sub":"many"}'`)
    expect(await history('2025-01-01', '2025-01-01')).toEqual([point('2025-01-01', 1037, 0)])
    await db.exec(`set request.jwt.claims = '{}'`)
    expect(await history('2020-01-01', '2026-12-26')).toEqual([])
    await db.exec('set role anon')
    await expect(history('2020-01-01', '2026-12-26')).rejects.toThrow(/permission denied/)
  } finally {
    await db.exec(`reset role; set role authenticated; set request.jwt.claims = '{"sub":"alice"}'`)
  }
})

it('reads one statement snapshot and picks up a committed balance edit on the next call', async () => {
  try {
    await db.exec('reset role')
    const { rows } = await db.query<{ points: NetWorthDataPoint[] }>(`
      with edit as (
        update account_daily_balances set balance_amount = balance_amount + 10
        where user_id = 'alice' and account_id = 103 and date = '2025-01-09' returning id
      )
      select public.get_net_worth_history('2025-01-10', '2025-01-10', 'daily') as points from edit
    `)
    expect(rows[0].points).toEqual([point('2025-01-10', 0.30, 0)])
    await db.exec('set role authenticated')
    expect(await history('2025-01-10', '2025-01-10')).toEqual([point('2025-01-10', 10.30, 0)])
  } finally {
    await db.exec(`reset role;
      update account_daily_balances set balance_amount = 0.20
      where user_id = 'alice' and account_id = 103 and date = '2025-01-09';
      set role authenticated`)
  }
})
