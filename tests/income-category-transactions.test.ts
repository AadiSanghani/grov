import { createClient } from '@supabase/supabase-js'
import { expect, it, vi } from 'vitest'
import { getAccounts } from '@/lib/accounts'
import { isReportIncome, toReportAccountMap } from '@/lib/report-summary'
import { getIncomeCategoryTransactions, getTransactionsInRange } from '@/lib/transactions'
import { createServerSupabaseClient } from '@/ssr/client'

vi.mock('@clerk/nextjs/server', () => ({ auth: async () => ({ userId: 'owner' }) }))
vi.mock(import('@/ssr/client'), async (importOriginal) => ({
  ...await importOriginal(),
  createServerSupabaseClient: vi.fn(),
}))

const accounts = [
  { id: 1, user_id: 'owner', account_type: 'Investments', archived_at: null },
  { id: 2, user_id: 'owner', account_type: 'Investments', archived_at: '2026-11-01' },
  { id: 3, user_id: 'owner', account_type: 'Cash', archived_at: '2026-11-01' },
  { id: 4, user_id: 'other', account_type: 'Investments', archived_at: null },
  { id: 5, user_id: 'owner', account_type: null, archived_at: null },
]

const incoming = {
  user_id: 'owner', transaction_type: 'incoming', date: '2026-10-01', incoming_subtype: null,
  merchant: 'Employer', category: 'paychecks', amount: 100, to_account_type_id: 1,
}
const transactions = [
  ...[1, 2, 3, 4, 5, 999, null].map(account_type_id => ({ ...incoming, account_type_id })),
  { ...incoming, account_type_id: null, date: '2026-10-31', incoming_subtype: 'income' },
  { ...incoming, account_type_id: null, incoming_subtype: 'reimbursement' },
  { ...incoming, account_type_id: null, category: 'expense-reimbursement' },
  { ...incoming, account_type_id: null, transaction_type: 'transfer' },
  { ...incoming, account_type_id: null, transaction_type: 'outgoing' },
  { ...incoming, account_type_id: null, user_id: 'other' },
  { ...incoming, account_type_id: null, date: '2026-11-01' },
].map((row, index) => ({ ...row, id: index + 1 }))

it.each([false, true])('matches the old account lookup in one read (empty period: %s)', async empty => {
  const start = empty ? '2026-12-01' : '2026-10-01'
  const end = empty ? '2026-12-31' : '2026-10-31'
  const reads: string[] = []
  const client = createClient('https://example.test', 'test-key', {
    accessToken: async () => 'test',
    global: { fetch: async url => {
      const { pathname, searchParams: params } = new URL(String(url))
      const table = pathname.split('/').pop()!
      reads.push(table)
      expect(params.get('user_id')).toBe('eq.owner')
      if (table === 'account_types') {
        expect(params.has('archived_at')).toBe(false)
        return Response.json(accounts.filter(account => account.user_id === 'owner'))
      }
      expect(table).toBe('transactions')
      expect(params.getAll('date')).toEqual(['gte.' + start, 'lte.' + end])
      expect(params.get('order')).toBe('date.desc')
      const rows = transactions.filter(row => row.user_id === 'owner' && row.date >= start && row.date <= end)
        .sort((a, b) => b.date.localeCompare(a.date))
      if (params.get('select') === '*') return Response.json(rows)
      expect(params.get('select')).toBe('*,source_account:account_types!transactions_account_type_id_fkey(account_type)')
      expect(params.get('source_account.user_id')).toBe('eq.owner')
      expect(params.has('source_account.archived_at')).toBe(false)
      return Response.json(rows.map(row => {
        const account = accounts.find(account => account.id === row.account_type_id && account.user_id === 'owner')
        return { ...row, source_account: account ? { account_type: account.account_type } : null }
      }))
    } },
  })
  vi.mocked(createServerSupabaseClient).mockReturnValue(client)

  const range = await getTransactionsInRange(start, end)
  const accountMap = toReportAccountMap(await getAccounts({ includeArchived: true }))
  const expected = range.filter(row => isReportIncome(row, accountMap))
  expect(reads.splice(0)).toEqual(['transactions', 'account_types'])

  const actual = await getIncomeCategoryTransactions(start, end)
  expect(actual).toEqual(expected)
  expect(actual.map(row => row.id)).toEqual(empty ? [] : ['8', '3', '4', '5', '6', '7'])
  expect(reads).toEqual(['transactions'])
})
