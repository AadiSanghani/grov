// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { createClient } from '@supabase/supabase-js'
import { getCashFlowTransactions } from '@/lib/transactions'

vi.mock('@clerk/nextjs/server', () => ({ auth: async () => ({ userId: 'owner' }) }))
vi.mock('@/ssr/client', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/ssr/client')>(),
  createServerSupabaseClient: () => createClient('http://fixture.local', 'test-key'),
}))

afterEach(() => vi.unstubAllGlobals())

const deduction = { id: 1, label: 'FIT', amount: 10, target_account_id: null }
const paycheck = {
  id: 8, date: '2026-01-31', transaction_type: 'incoming', amount: 200, category: 'salary',
  notes: 'Ledger note', updated_at: '2026-01-31T17:45:00Z',
  deductions: [deduction], deduction_count: [{ count: 2 }],
}

function page(rows: unknown[], count?: number) {
  return Response.json(rows, { headers: count == null ? {} : { 'content-range': `0-${rows.length - 1}/${count}` } })
}

it('continues both capped reads with owner filters and keeps same-day parents without deductions', async () => {
  const requests: URL[] = []
  const replies = [
    page([paycheck], 3),
    page([{ ...deduction, id: 2 }]),
    page([
      { ...paycheck, id: 9, transaction_type: 'outgoing' },
      { ...paycheck, id: 10, deductions: null, deduction_count: [{ count: 0 }] },
    ], 2),
  ]
  vi.stubGlobal('fetch', async (url: string) => {
    requests.push(new URL(url))
    return replies.shift()!
  })

  const transactions = await getCashFlowTransactions('2026-01-01', '2026-01-31')
  expect(transactions[0]).toMatchObject({
    date: new Date('2026-01-31T12:00:00Z'),
    updated_at: new Date(paycheck.updated_at),
    notes: paycheck.notes,
  })
  expect(transactions.map(t => [t.id, t.category, t.deductions?.map(d => d.id)])).toEqual([
    ['8', 'salary', [1, 2]], ['9', 'salary', undefined], ['10', 'salary', []],
  ])
  expect(requests.map(url => url.pathname.split('/').at(-1))).toEqual(['transactions', 'payroll_deductions', 'transactions'])
  for (const { searchParams } of requests) expect(searchParams.get('user_id')).toBe('eq.owner')
  for (const { searchParams } of [requests[0], requests[2]]) {
    expect(searchParams.getAll('date')).toEqual(['gte.2026-01-01', 'lte.2026-01-31'])
    expect(searchParams.get('deductions.user_id')).toBe('eq.owner')
    expect(searchParams.get('deduction_count.user_id')).toBe('eq.owner')
  }
  expect(requests[1].searchParams.get('transaction_id')).toBe('eq.8')
  expect(requests[1].searchParams.get('id')).toBe('gt.1')
  expect(requests[2].searchParams.get('or')).toBe('(date.lt.2026-01-31,and(date.eq.2026-01-31,id.gt.8))')
})

it('rejects the period when the deduction continuation fails', async () => {
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(page([paycheck], 1))
    .mockResolvedValueOnce(Response.json({ message: 'deduction read failed' }, { status: 403 })))
  await expect(getCashFlowTransactions('2026-01-01', '2026-01-31')).rejects.toMatchObject({ message: 'deduction read failed' })
})

it('rejects a parent continuation that silently loses a remaining row', async () => {
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(page([{ ...paycheck, transaction_type: 'outgoing' }], 2))
    .mockResolvedValueOnce(page([], 0)))
  await expect(getCashFlowTransactions('2026-01-01', '2026-01-31')).rejects.toThrow('Incomplete cash flow transactions')
})
