// @vitest-environment node
import { createClient } from '@supabase/supabase-js'
import { beforeEach, expect, it, vi } from 'vitest'
import { createTransaction, updateTransaction } from '@/lib/transactions'
import { createServerSupabaseClient } from '@/ssr/client'

const { auth } = vi.hoisted(() => ({ auth: vi.fn() }))
vi.mock('@clerk/nextjs/server', () => ({ auth }))
vi.mock(import('@/ssr/client'), async (importOriginal) => ({
  ...await importOriginal(), createServerSupabaseClient: vi.fn(),
}))

const stored = { id: 7, user_id: 'owner', transaction_type: 'incoming', category: 'salary', incoming_subtype: 'reimbursement' }
const deduction = { label: 'Tax', amount: 2 }
const transport = vi.fn<typeof fetch>()
const client = createClient('https://example.test', 'synthetic-key', {
  accessToken: async () => 'synthetic-token',
  global: { fetch: transport },
})

beforeEach(() => {
  auth.mockResolvedValue({ userId: 'owner' })
  vi.mocked(createServerSupabaseClient).mockReturnValue(client)
  transport.mockReset().mockImplementation(async (_, init) => {
    if (init?.method === 'DELETE') return new Response(null, { status: 204 })
    const body = JSON.parse(String(init?.body ?? '{}'))
    return Response.json({ ...stored, ...(body.p_transaction ?? body) })
  })
})

function methods() {
  return transport.mock.calls.map(([, init]) => init?.method)
}

function expectScopedTransactionRequests() {
  for (const [url, init] of transport.mock.calls) {
    const { pathname, searchParams } = new URL(String(url))
    if (pathname.endsWith('/transactions')) {
      expect(searchParams.get('id')).toBe('eq.7')
      expect(searchParams.get('user_id')).toBe('eq.owner')
      expect(new Headers(init?.headers).get('Accept')).toBe('application/vnd.pgrst.object+json')
      if (init?.method === 'PATCH') {
        expect(new Headers(init.headers).get('Prefer')).toContain('return=representation')
      } else {
        expect(searchParams.get('select')?.split(',').sort()).toEqual(['category', 'incoming_subtype', 'transaction_type'])
      }
    }
  }
}

it.each(['outgoing', 'incoming', 'transfer'] as const)('saves a full %s edit in one transaction request', async (type) => {
  const result = await updateTransaction('7', {
    transaction_type: type, category: 'salary', incoming_subtype: type === 'incoming' ? 'income' : null,
    amount: 10, merchant: 'Example', date: '2026-01-02', account_type_id: '1', notes: '',
    spending_amount: 0, to_account_type_id: '2', deductions: type === 'incoming' ? [deduction] : [],
  })
  expect(result).toMatchObject({
    id: 7, transaction_type: type, amount: 10, date: '2026-01-02',
    incoming_subtype: type === 'incoming' ? 'income' : null,
    spending_amount: type === 'outgoing' ? 0 : null,
    to_account_type_id: type === 'transfer' ? '2' : null,
  })
  expectScopedTransactionRequests()
  if (type === 'incoming') {
    expect(methods()).toEqual(['POST'])
    const [url, init] = transport.mock.calls[0]
    expect(new URL(String(url)).pathname).toBe('/rest/v1/rpc/save_paycheck_with_deductions')
    expect(JSON.parse(String(init?.body))).toMatchObject({ p_id: '7', p_deductions: [deduction] })
  } else {
    expect(methods()).toEqual(['PATCH', 'DELETE'])
    expect(new URL(String(transport.mock.calls[1][0])).pathname).toBe('/rest/v1/payroll_deductions')
  }
})

it.each([
  { notes: 'edited' },
  { transaction_type: 'incoming' as const, category: 'salary', incoming_subtype: null },
])('preserves the stored subtype for partial input %o', async (patch) => {
  const result = await updateTransaction('7', patch)
  expect(result.incoming_subtype).toBe('reimbursement')
  expect(methods()).toEqual(['GET', 'PATCH'])
  expectScopedTransactionRequests()
})

it('derives a legacy null subtype from the stored category', async () => {
  transport.mockResolvedValueOnce(Response.json({ ...stored, category: 'expense-reimbursement', incoming_subtype: null }))
  const result = await updateTransaction('7', { transaction_type: 'incoming', incoming_subtype: null })
  expect(result.incoming_subtype).toBe('reimbursement')
})

it.each([
  ['foreign or missing row on a full edit', false, ['POST']],
  ['missing row on a partial read', true, ['GET']],
  ['row disappeared after the partial read', true, ['GET', 'POST']],
] as const)('stops before deductions for a %s', async (_, partial, expectedMethods) => {
  if (expectedMethods.length === 2) transport.mockResolvedValueOnce(Response.json(stored))
  const error = { code: 'PGRST116', message: 'Cannot coerce the result to a single JSON object' }
  transport.mockResolvedValueOnce(Response.json(error, { status: 406 }))
  const patch = partial ? {} : { transaction_type: 'incoming' as const, category: 'salary', incoming_subtype: 'income' as const }
  await expect(updateTransaction('7', { ...patch, deductions: [deduction] })).rejects.toMatchObject(error)
  expect(methods()).toEqual(expectedMethods)
  expectScopedTransactionRequests()
})

it('requires authentication before any request', async () => {
  auth.mockResolvedValue({ userId: null })
  await expect(updateTransaction('7', {})).rejects.toThrow('User not authenticated')
  expect(methods()).toEqual([])
})

it('rejects malformed incoming deductions and a missing edit ID before writing', async () => {
  const paycheck = { transaction_type: 'incoming' as const, category: 'salary', incoming_subtype: 'income' as const }
  await expect(updateTransaction('7', { ...paycheck, deductions: null! })).rejects.toThrow(/array/)
  await expect(updateTransaction(null!, { ...paycheck, deductions: [] })).rejects.toThrow(/ID/)
  expect(methods()).toEqual([])
})

const paycheck = {
  transaction_type: 'incoming' as const, amount: 100, date: '2026-12-25',
  merchant: 'Employer', account_type_id: '1', category: 'salary',
}

it.each([
  [undefined, '/rest/v1/transactions'],
  [[], '/rest/v1/transactions'],
  [[deduction], '/rest/v1/rpc/save_paycheck_with_deductions'],
] as const)('creates with deductions %j in one request', async (deductions, path) => {
  await createTransaction({ ...paycheck, deductions: deductions && [...deductions] })
  expect(methods()).toEqual(['POST'])
  expect(new URL(String(transport.mock.calls[0][0])).pathname).toBe(path)
})

it('rejects null deductions on incoming creation before the parent insert', async () => {
  await expect(createTransaction({ ...paycheck, deductions: null! })).rejects.toThrow(/array/)
  expect(methods()).toEqual([])
})

it('passes an empty array on a partial clear without rounding the parent ID', async () => {
  const id = '9007199254740993'
  await updateTransaction(id, { deductions: [] })
  expect(methods()).toEqual(['GET', 'POST'])
  expect(JSON.parse(String(transport.mock.calls[1][1]?.body))).toMatchObject({
    p_id: id, p_transaction: { incoming_subtype: 'reimbursement' }, p_deductions: [],
  })
})
