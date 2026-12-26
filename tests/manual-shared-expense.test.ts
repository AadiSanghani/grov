// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { createClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createManualSharedExpense } from '@/lib/trip-shared-ledger'
import { createServerSupabaseClient } from '@/ssr/client'

vi.mock('server-only', () => ({}))
vi.mock('@clerk/nextjs/server', () => ({ auth: async () => ({ userId: 'owner' }) }))
vi.mock('@/ssr/client', () => ({ createServerSupabaseClient: vi.fn() }))

const db = new PGlite()
const expense = {
  tripId: '1', date: '2026-12-01', description: '  Dinner  ', paidBy: 'me' as const,
  totalCost: 24, myShare: 10, accountId: '1', currency: '', grovCategory: 'Dining',
}

beforeAll(async () => {
  await db.exec(`
    create role anon; create role authenticated;
    create schema auth;
    create function auth.jwt() returns jsonb language sql stable as
      $$ select current_setting('request.jwt.claims')::jsonb $$;
    create table account_types (id bigserial primary key, user_id text, account_type text, account_balance text);
    create table transactions (id bigserial primary key, user_id text not null, transaction_type text,
      amount numeric(15,2), date date, merchant text, category text, notes text, account_type_id bigint);
  `)
  for (const file of [
    '20260126024517_add_category_column_and_balance_history',
    '20260209000000_add_spending_amount', '20260210000000_add_transfer_type_and_to_account',
    '20260211000000_add_payroll_deductions', '20260212000000_allow_account_delete_with_transactions',
    '20260215000000_add_incoming_subtype', '20260216000000_add_trips', '20260509000000_add_trip_shared_ledger',
    '20260822221008_atomic_account_balance_updates', '20260822221946_fix_atomic_balance_trigger_edges',
    '20261226122759_import_trip_csv', '20261226131705_create_manual_shared_expense',
  ]) {
    await db.exec(await readFile(`supabase/migrations/${file}.sql`, 'utf8'))
  }
  await db.exec(`
    grant usage on schema auth to authenticated;
    grant select, insert, update on all tables in schema public to authenticated;
    grant usage on all sequences in schema public to authenticated;
  `)
}, 20000)
beforeEach(async () => {
  await db.exec(`
    reset role;
    truncate account_types, trips restart identity cascade;
    insert into account_types(user_id, category, account_balance) values ('owner','asset','100'), ('other','asset','80');
    insert into trips(user_id, name) values ('owner','Japan'), ('other','Private');
    set role authenticated;
    set request.jwt.claims = '{"sub":"owner"}';
  `)
})
afterAll(() => db.close())

async function post(args: Record<string, unknown>) {
  const result = await db.query<{ entry: Record<string, unknown> }>(`
    select public.create_manual_shared_expense(
      p_trip => $1, p_date => $2, p_description => $3, p_paid_by_me => $4, p_total => $5,
      p_share => $6, p_currency => $7, p_category => $8, p_account => $9, p_notes => $10
    ) as entry
  `, [args.p_trip, args.p_date, args.p_description, args.p_paid_by_me, args.p_total, args.p_share,
    args.p_currency, args.p_category, args.p_account, args.p_notes])
  return result.rows[0].entry
}

it.each([
  { paidBy: 'me' as const, myShare: 10, posted: true, balance: 76 },
  { paidBy: 'friend' as const, myShare: 10, posted: true, balance: 100 },
  { paidBy: 'friend' as const, myShare: 0.005, posted: false, balance: 100 },
])('creates a $paidBy-paid expense with share $myShare through the server action', async ({ paidBy, myShare, posted, balance }) => {
  const requests: string[] = []
  const client = createClient('https://example.test', 'key', {
    accessToken: async () => 'fixture',
    global: { fetch: async (url, init) => {
      const path = new URL(String(url)).pathname.replace('/rest/v1/', '')
      requests.push(path)
      const body = JSON.parse(String(init?.body || '{}'))
      expect(path).toBe('rpc/create_manual_shared_expense')
      return Response.json(await post(body))
    } },
  })
  vi.mocked(createServerSupabaseClient).mockReturnValue(client)
  const result = await createManualSharedExpense({ ...expense, paidBy, myShare })
  expect(requests).toEqual(['rpc/create_manual_shared_expense'])
  const paidByMe = paidBy === 'me'
  expect(result).toMatchObject({
    id: expect.any(String), user_id: 'owner', trip_id: '1', transaction_id: null,
    description: 'Dinner', source: 'manual', posting_status: posted ? 'posted' : 'ignored',
    currency: 'CAD', payer_names: [paidByMe ? 'Me' : 'Friend'],
    participant_amounts: { Me: paidByMe ? 24 - myShare : -myShare },
  })
  const links = await db.query(`select t.amount::float, t.spending_amount::float, t.affects_balance,
    t.account_type_id, t.notes, t.source_type, t.transaction_type, t.merchant, t.category, t.date::text
    from trip_shared_entries e join transactions t on t.id = e.transaction_id and t.trip_entry_id = e.id
    join trip_transactions l on l.transaction_id = t.id and l.trip_id = t.trip_id
    where e.id = $1 and e.trip_id = t.trip_id and l.user_id = e.user_id and t.user_id = e.user_id`, [result.id])
  expect(links.rows).toEqual(posted ? [{
    amount: paidByMe ? 24 : myShare, spending_amount: myShare, affects_balance: paidByMe,
    account_type_id: paidByMe ? 1 : null, notes: 'Manual trip shared expense', source_type: 'trip_shared_expense',
    transaction_type: 'outgoing', merchant: 'Dinner', category: 'Dining', date: expense.date,
  }] : [])
  expect((await db.query('select account_balance::float as balance from account_types where id = 1')).rows).toEqual([{ balance }])
  expect((await db.query('select balance_amount::float as delta from account_daily_balances')).rows).toEqual(paidByMe ? [{ delta: -24 }] : [])
  expect((await db.query('select id from payroll_deductions')).rows).toEqual([])
})

const rpcExpense = {
  p_trip: 1, p_date: expense.date, p_description: 'Dinner', p_paid_by_me: true, p_total: 24,
  p_share: 10, p_currency: 'CAD', p_category: 'Dining', p_account: 1, p_notes: 'Team dinner',
}

async function expectNoWrites() {
  await db.exec('reset role')
  expect((await db.query(`select
    (select count(*)::int from trip_shared_entries) as entries,
    (select count(*)::int from transactions) as transactions,
    (select count(*)::int from trip_transactions) as links,
    (select count(*)::int from account_daily_balances) as history,
    (select count(*)::int from payroll_deductions) as deductions,
    (select array_agg(account_balance::int order by id) from account_types) as balances`)).rows)
    .toEqual([{ entries: 0, transactions: 0, links: 0, history: 0, deductions: 0, balances: [100, 80] }])
  await db.exec('set role authenticated')
}

it('denies foreign references and requires an authenticated subject', async () => {
  await expect(post({ ...rpcExpense, p_trip: 2 })).rejects.toThrow('Trip not found')
  await expect(post({ ...rpcExpense, p_account: 2 })).rejects.toThrow('Account not found')
  await db.exec("set request.jwt.claims = '{}'")
  await expect(post(rpcExpense)).rejects.toThrow('User not authenticated')
  await db.exec('set role anon')
  await expect(post(rpcExpense)).rejects.toThrow(/permission denied/)
  await expectNoWrites()
})

it('validates amounts and the required payer account inside the RPC', async () => {
  for (const override of [{ p_total: 0 }, { p_share: -1 }, { p_share: 25 }, { p_total: 'NaN' }, { p_share: null }]) {
    await expect(post({ ...rpcExpense, ...override })).rejects.toThrow('Amounts are invalid')
  }
  await expect(post({ ...rpcExpense, p_account: null })).rejects.toThrow('Account is required when you paid')
  await expectNoWrites()
})

it('rolls back even the balance trigger on a final link failure and permits distinct identical submissions', async () => {
  await db.exec(`
    reset role;
    create policy deny_fixture_link on trip_transactions as restrictive for insert with check (false);
    set role authenticated;
  `)
  await expect(post(rpcExpense)).rejects.toThrow(/row-level security/)
  await expectNoWrites()
  await db.exec('reset role; drop policy deny_fixture_link on trip_transactions; set role authenticated;')
  await post(rpcExpense)
  await post(rpcExpense)
  expect((await db.query(`select count(distinct e.id)::int as entries, count(distinct t.id)::int as transactions
    from trip_shared_entries e join transactions t on t.id = e.transaction_id and t.trip_entry_id = e.id
    join trip_transactions l on l.transaction_id = t.id and l.trip_id = e.trip_id
    where t.notes = 'Team dinner'`)).rows).toEqual([{ entries: 2, transactions: 2 }])
  expect((await db.query('select account_balance::float as balance from account_types where id = 1')).rows)
    .toEqual([{ balance: 52 }])
})
