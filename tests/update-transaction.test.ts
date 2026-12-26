// @vitest-environment node
import { createClient } from '@supabase/supabase-js'
import { beforeEach, expect, it, vi } from 'vitest'
import { updateTransaction } from '@/lib/transactions'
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
    return Response.json({ ...stored, ...JSON.parse(String(init?.body ?? '{}')) })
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
  expect(methods()).toEqual(type === 'incoming' ? ['PATCH', 'DELETE', 'POST'] : ['PATCH', 'DELETE'])
  expectScopedTransactionRequests()
  const [url] = transport.mock.calls[1]
  expect(new URL(String(url)).pathname).toBe('/rest/v1/payroll_deductions')
  if (type === 'incoming') {
    expect(JSON.parse(String(transport.mock.calls[2][1]?.body))).toEqual([{ ...deduction, transaction_id: 7, user_id: 'owner', target_account_id: null }])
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
  ['foreign or missing row on a full edit', false, ['PATCH']],
  ['missing row on a partial read', true, ['GET']],
  ['row disappeared after the partial read', true, ['GET', 'PATCH']],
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

it.each(['PATCH', 'DELETE', 'POST'])('propagates a %s failure and stops the deduction sequence', async (method) => {
  const sequence = ['PATCH', 'DELETE', 'POST']
  for (const step of sequence.slice(0, sequence.indexOf(method))) {
    transport.mockResolvedValueOnce(step === 'PATCH' ? Response.json(stored) : new Response(null, { status: 204 }))
  }
  const error = { code: '23514', message: 'constraint violation' }
  transport.mockResolvedValueOnce(Response.json(error, { status: 400 }))
  await expect(updateTransaction('7', {
    transaction_type: 'incoming', category: 'salary', incoming_subtype: 'income', deductions: [deduction],
  })).rejects.toMatchObject(error)
  expect(methods()).toEqual(sequence.slice(0, sequence.indexOf(method) + 1))
})
