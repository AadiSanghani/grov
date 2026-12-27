// @vitest-environment node
import { createClient } from '@supabase/supabase-js'
import { expect, test, vi } from 'vitest'
import { updateInvestmentTransaction } from '@/lib/investments/transactions'
import { createServerSupabaseClient, requireUserId } from '@/ssr/client'

vi.mock('@/ssr/client', () => ({
  createServerSupabaseClient: vi.fn(),
  requireUserId: vi.fn(async () => 'portfolio-owner'),
}))

function useMockTransport(fetch: typeof globalThis.fetch) {
  vi.mocked(createServerSupabaseClient).mockReturnValue(createClient('https://example.test', 'test-key', {
    global: { fetch },
    auth: { persistSession: false, autoRefreshToken: false },
  }))
}

function missingTradeResponse() {
  return Response.json({
    code: 'PGRST116',
    details: 'The result contains 0 rows',
    message: 'Cannot coerce the result to a single JSON object',
  }, { status: 406 })
}

test('reports an absent trade from the user-scoped update and propagates other database errors', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(missingTradeResponse())
    .mockResolvedValueOnce(Response.json({ code: '42501', message: 'permission denied' }, { status: 403 }))
  useMockTransport(fetch)

  await expect(updateInvestmentTransaction('42', { quantity: 3 })).rejects.toThrow('Investment transaction not found')
  await expect(updateInvestmentTransaction('42', { quantity: 3 })).rejects.toMatchObject({ code: '42501' })

  expect(fetch).toHaveBeenCalledTimes(2)
  for (const [input, init] of fetch.mock.calls) {
    const url = new URL(String(input))
    expect(init?.method).toBe('PATCH')
    expect(url.pathname).toBe('/rest/v1/investment_transactions')
    expect(url.searchParams.get('user_id')).toBe('eq.portfolio-owner')
    expect(url.searchParams.get('id')).toBe('eq.42')
  }
})

const trade = {
  id: 12, user_id: 'portfolio-owner', account_type_id: 3, security_id: 4, transaction_type: 'BUY',
  trade_date: '2026-01-02', quantity: '1.5', unit_price: '25', fees: '0', trade_currency: 'CAD',
  fx_rate_to_cad: null, notes: 'original', created_at: '2026-01-02', updated_at: '2026-01-02',
  investment_securities: { id: 4, ticker: 'TEST', yahoo_symbol: 'TEST', name: 'Test', asset_type: 'stock', quote_currency: 'CAD' },
  account_types: { account_name: 'Test account' },
}

test('returns the edited trade with its relations and leaves a foreign trade untouched', async () => {
  const rows = [{ ...trade }, { ...trade, id: 13, user_id: 'other' }]
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const { searchParams } = new URL(String(input))
    const row = rows.find(row =>
      searchParams.get('id') === `eq.${row.id}` &&
      searchParams.get('user_id') === `eq.${row.user_id}`,
    )
    if (!row) return missingTradeResponse()
    Object.assign(row, JSON.parse(String(init?.body)))
    return Response.json(row)
  })
  useMockTransport(fetch)

  const updated = await updateInvestmentTransaction('12', { notes: ' edited ', fees: 0 })
  expect(fetch).toHaveBeenCalledTimes(1)
  const [url, init] = fetch.mock.calls[0]
  const { pathname, searchParams } = new URL(String(url))
  expect(init?.method).toBe('PATCH')
  expect(pathname).toBe('/rest/v1/investment_transactions')
  expect(searchParams.get('select')).toContain('investment_securities(')
  expect(searchParams.get('select')).toContain('account_types(')
  expect(new Headers(init?.headers).get('prefer')).toContain('return=representation')
  expect(JSON.parse(String(init?.body))).toEqual({ notes: 'edited', fees: 0, updated_at: expect.any(String) })
  expect(updated).toMatchObject({
    id: '12', user_id: 'portfolio-owner', notes: 'edited', quantity: 1.5, fees: 0,
    account_name: 'Test account', security: { id: '4', ticker: 'TEST' },
  })

  await expect(updateInvestmentTransaction('13', { notes: 'edited' })).rejects.toThrow('Investment transaction not found')
  expect(fetch.mock.calls.map(([, init]) => init?.method)).toEqual(['PATCH', 'PATCH'])
  const foreignFilters = new URL(String(fetch.mock.calls[1][0])).searchParams
  expect(foreignFilters.get('id')).toBe('eq.13')
  expect(foreignFilters.get('user_id')).toBe('eq.portfolio-owner')
  expect(rows[1].notes).toBe('original')
})

test('validates before authentication and requires a user before opening the database client', async () => {
  vi.mocked(requireUserId).mockRejectedValueOnce(new Error('User not authenticated'))
  await expect(updateInvestmentTransaction('12', { quantity: 0 })).rejects.toThrow('Quantity must be greater than zero')
  expect(requireUserId).not.toHaveBeenCalled()
  await expect(updateInvestmentTransaction('12', { quantity: 1 })).rejects.toThrow('User not authenticated')
  expect(createServerSupabaseClient).not.toHaveBeenCalled()
})
