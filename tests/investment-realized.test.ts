// @vitest-environment node
import { createClient } from '@supabase/supabase-js'
import { expect, test, vi } from 'vitest'
import { getInvestmentRealizedData } from '@/lib/investments/portfolio'
import { createServerSupabaseClient } from '@/ssr/client'

vi.mock('@clerk/nextjs/server', () => ({ auth: async () => ({ userId: 'investor' }) }))
vi.mock(import('@/ssr/client'), async (importOriginal) => ({
  ...await importOriginal(),
  createServerSupabaseClient: vi.fn(),
}))

const buy = {
  id: 1, user_id: 'investor', account_type_id: 7, security_id: 1, transaction_type: 'BUY',
  trade_date: '2025-01-01', created_at: '2025-01-01', trade_currency: 'USD',
  quantity: 1, unit_price: 10, fees: 0, fx_rate_to_cad: null,
}
const drip = { ...buy, id: 2, security_id: 2, transaction_type: 'DRIP', trade_currency: 'EUR' }
const sell = { ...buy, id: 3, transaction_type: 'SELL', unit_price: 15 }
const empty = { rows: [], totals: { proceeds_cad: 0, cost_basis_cad: 0, realized_pnl_cad: 0 } }
const totals = { proceeds_cad: 18.75, cost_basis_cad: 12.5, realized_pnl_cad: 6.25 }
const sale = {
  rows: [{
    trade_date: buy.trade_date, account_type_id: '7', account_name: 'Investment Account',
    ticker: 'UNKNOWN', quantity_sold: 1, ...totals,
  }],
  totals,
}

test.each([
  { name: 'empty', rows: [], result: empty, fxCurrencies: [] },
  { name: 'foreign buy and DRIP', rows: [buy, drip], result: empty, fxCurrencies: [] },
  { name: 'foreign sale', rows: [sell, drip, buy], result: sale, fxCurrencies: ['eq.EUR', 'eq.USD'] },
  { name: 'sale without purchase history', rows: [sell], result: empty, fxCurrencies: ['eq.USD'] },
])('$name', async ({ rows, result, fxCurrencies }) => {
  const transactionQueries: URLSearchParams[] = []
  const requestedCurrencies = new Set<string | null>()
  const client = createClient('https://example.test', 'synthetic-key', {
    global: { fetch: async (input) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/investment_transactions')) {
        transactionQueries.push(url.searchParams)
        return Response.json(rows)
      }
      expect(url.pathname).toBe('/rest/v1/investment_fx_rates_cache')
      requestedCurrencies.add(url.searchParams.get('base_currency'))
      const rateDate = url.searchParams.get('rate_date')?.split('.')[1]
      return Response.json(url.searchParams.has('limit') ? [{ rate_date: rateDate, rate: 1.25 }] : [])
    } },
  })
  vi.mocked(createServerSupabaseClient).mockReturnValue(client)

  expect(await getInvestmentRealizedData({ accountTypeId: '7', startDate: buy.trade_date })).toEqual(result)
  expect(transactionQueries).toHaveLength(1)
  expect(transactionQueries[0].get('user_id')).toBe('eq.investor')
  expect(transactionQueries[0].get('account_type_id')).toBe('eq.7')
  expect(transactionQueries[0].get('trade_date')).toBe('gte.2025-01-01')
  expect([...requestedCurrencies].sort()).toEqual(fxCurrencies)
})

test('propagates failure to read transactions', async () => {
  const failure = { code: '42501', message: 'Read denied' }
  const client = createClient('https://example.test', 'synthetic-key', {
    global: { fetch: async () => Response.json(failure, { status: 403 }) },
  })
  vi.mocked(createServerSupabaseClient).mockReturnValue(client)
  await expect(getInvestmentRealizedData()).rejects.toMatchObject(failure)
})

test('reads USD quotes for a CAD purchase and DRIP but skips the sale date', async () => {
  const purchase = {
    ...buy, trade_currency: 'CAD', fees: 1,
    investment_securities: { id: 1, ticker: 'ACME', quote_currency: 'USD' },
  }
  const reinvestment = { ...purchase, id: 2, transaction_type: 'DRIP', trade_date: '2025-01-02' }
  const sale = { ...purchase, id: 3, transaction_type: 'SELL', trade_date: '2025-01-03', quantity: 2, unit_price: 15 }
  const rateDates: string[] = []
  const client = createClient('https://example.test', 'synthetic-key', {
    global: { fetch: async (input) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/investment_transactions')) {
        return Response.json([sale, reinvestment, purchase])
      }
      expect(url.pathname).toBe('/rest/v1/investment_fx_rates_cache')
      expect(url.searchParams.get('base_currency')).toBe('eq.USD')
      const date = url.searchParams.get('rate_date')!.split('.')[1]
      rateDates.push(date)
      return Response.json([{ rate_date: date, rate: 1.25 }])
    } },
  })
  vi.mocked(createServerSupabaseClient).mockReturnValue(client)

  const result = await getInvestmentRealizedData()
  expect(result.totals).toEqual({ proceeds_cad: 29, cost_basis_cad: 22, realized_pnl_cad: 7 })
  expect(rateDates).toEqual([purchase.trade_date, reinvestment.trade_date])
})
