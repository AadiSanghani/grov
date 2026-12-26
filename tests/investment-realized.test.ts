// @vitest-environment node
import { createClient } from '@supabase/supabase-js'
import { expect, test, vi } from 'vitest'
import { loadYahooClient } from '@/lib/investments/yahoo'
import { getInvestmentRealizedData } from '@/lib/investments/portfolio'
import { createServerSupabaseClient } from '@/ssr/client'

vi.mock(import('@/lib/investments/yahoo'), async (original) => ({ ...await original(), loadYahooClient: vi.fn() }))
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
const security = { id: 1, ticker: 'Acme', quote_currency: 'USD' }
const acmeBuy = { ...buy, investment_securities: security }
const sold = { ...sell, investment_securities: security }
const heldDrip = { ...drip, trade_currency: 'USD', investment_securities: { ...security, id: 2, ticker: 'HELD' } }
const mixed = [sold, heldDrip, acmeBuy]
const acmeSale = { rows: [{ ...sale.rows[0], ticker: security.ticker }], totals }

test.each([
  { name: 'empty', rows: [], result: empty, fxCurrencies: [] },
  { name: 'foreign buy and DRIP', rows: [buy, drip], result: empty, fxCurrencies: [] },
  { name: 'foreign sale', rows: [sell, drip, buy], result: sale, fxCurrencies: ['eq.EUR', 'eq.USD'] },
  { name: 'sale without purchase history', rows: [sell], result: empty, fxCurrencies: ['eq.USD'] },
  { name: 'partial ticker', ticker: 'Acm', rows: mixed, result: empty, fxCurrencies: [] },
  { name: 'held ticker', ticker: 'held', rows: mixed, result: empty, fxCurrencies: [] },
  { name: 'whitespace in filter', ticker: ' Acme', rows: mixed, result: empty, fxCurrencies: [] },
  { name: 'exact mixed case', ticker: 'aCME', rows: mixed, result: acmeSale, fxCurrencies: ['eq.USD'] },
  { name: 'empty ticker', ticker: '', rows: mixed, result: acmeSale, fxCurrencies: ['eq.USD'] },
  { name: 'unknown fallback', ticker: 'unknown', rows: [sell, buy], result: sale, fxCurrencies: ['eq.USD'] },
  { name: 'missing purchase join', ticker: 'acme', rows: [sold, buy], result: acmeSale, fxCurrencies: ['eq.USD'] },
  { name: 'missing sale join', ticker: 'other', rows: [sell, acmeBuy], result: empty, fxCurrencies: ['eq.USD'] },
  { name: 'conflicting join tickers', ticker: 'acme', rows: [
    { ...sold, investment_securities: { ...security, ticker: 'OTHER' } }, acmeBuy,
  ], result: acmeSale, fxCurrencies: ['eq.USD'] },
  { name: 'conflicting join IDs', ticker: 'other', rows: [
    sold, { ...acmeBuy, investment_securities: { ...security, id: 2, ticker: 'OTHER' } },
  ], result: { rows: [{ ...sale.rows[0], ticker: 'OTHER' }], totals }, fxCurrencies: ['eq.USD'] },
])('$name', async ({ rows, result, fxCurrencies, ticker }) => {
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

  expect(await getInvestmentRealizedData({
    accountTypeId: '7', startDate: buy.trade_date, endDate: buy.trade_date, ticker,
  })).toEqual(result)
  expect(transactionQueries).toHaveLength(1)
  expect(transactionQueries[0].get('user_id')).toBe('eq.investor')
  expect(transactionQueries[0].get('account_type_id')).toBe('eq.7')
  expect(transactionQueries[0].getAll('trade_date')).toEqual(['gte.2025-01-01', 'lte.2025-01-01'])
  expect([...requestedCurrencies].sort()).toEqual(fxCurrencies)
})

test('propagates failure to read transactions', async () => {
  const failure = { code: '42501', message: 'Read denied' }
  const client = createClient('https://example.test', 'synthetic-key', {
    global: { fetch: async () => Response.json(failure, { status: 403 }) },
  })
  vi.mocked(createServerSupabaseClient).mockReturnValue(client)
  await expect(getInvestmentRealizedData({ ticker: 'Acm' })).rejects.toMatchObject(failure)
})

test('propagates a required FX read failure for a matching ticker', async () => {
  const failure = { code: '42501', message: 'Rate read denied' }
  const client = createClient('https://example.test', 'synthetic-key', {
    global: { fetch: async (input) => new URL(String(input)).pathname.endsWith('/investment_transactions')
      ? Response.json([sold, acmeBuy])
      : Response.json(failure, { status: 403 }) },
  })
  vi.mocked(createServerSupabaseClient).mockReturnValue(client)
  await expect(getInvestmentRealizedData({ ticker: 'Acme' })).rejects.toMatchObject(failure)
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

const usdSecurity = { id: 1, ticker: 'ACME', quote_currency: 'USD' }
const held = { ...buy, account_type_id: 8, trade_currency: 'EUR', investment_securities: usdSecurity }
const purchase = { ...buy, id: 2, quantity: 4, trade_date: '2025-01-03' }
const reinvest = { ...purchase, id: 3, transaction_type: 'DRIP', quantity: 2, unit_price: 7, trade_date: '2025-01-04' }
const partialSale = { ...sell, id: 4, quantity: 3, unit_price: 4, trade_date: '2025-01-06' }

interface Rate {
  base_currency: string
  rate_date: string
  rate: number
}

// Persist mock upserts so an earlier lookup can change the rate returned by a later one.
async function report(rows: typeof buy[], cache: Rate[] = []) {
  const reads: string[] = []
  const writes: string[] = []
  const chart = vi.fn(async (_symbol: string, { period2 }: { period2: string }) => {
    const date = new Date(period2)
    date.setUTCDate(date.getUTCDate() - 1)
    return { quotes: [{ date, close: 1 + date.getUTCDate() / 100 }] }
  })
  vi.mocked(loadYahooClient).mockResolvedValue({ chart, quote: vi.fn() })
  const client = createClient('https://example.test', 'synthetic-key', {
    global: { fetch: async (input, init) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/investment_transactions')) return Response.json(rows)
      expect(url.pathname).toBe('/rest/v1/investment_fx_rates_cache')
      if (init?.method === 'POST') {
        const row: Rate = JSON.parse(String(init.body))
        cache.push(row)
        writes.push(`${row.base_currency} ${row.rate_date}`)
        return new Response(null, { status: 201 })
      }
      const currency = url.searchParams.get('base_currency')!.slice(3)
      const dates = url.searchParams.getAll('rate_date')
      reads.push([currency, ...dates, ...(url.searchParams.get('select') === 'rate_date' ? ['earliest'] : [])].join(' '))
      const matches = cache.filter((r) => r.base_currency === currency && dates.every((filter) => {
        const [op, date] = filter.split('.')
        return op === 'lt' ? r.rate_date < date : op === 'lte' ? r.rate_date <= date : r.rate_date >= date
      })).sort((a, b) => a.rate_date.localeCompare(b.rate_date))
      if (url.searchParams.get('order')?.includes('.desc')) matches.reverse()
      return Response.json(url.searchParams.has('limit') ? matches.slice(0, 1) : matches)
    } },
  })
  vi.mocked(createServerSupabaseClient).mockReturnValue(client)
  vi.useFakeTimers({ toFake: ['Date'] })
  // Keep the UTC rate date and local valuation date on January 8 in every timezone.
  vi.setSystemTime((Date.parse('2025-01-08T12:00:00Z') + Date.parse('2025-01-08T12:00:00')) / 2)
  try {
    return { result: await getInvestmentRealizedData(), reads, writes, providerCalls: chart.mock.calls.length }
  } finally {
    vi.useRealTimers()
  }
}

test.each([
  { name: 'cold', rates: [], proceeds: 12.96, basis: 29.16, gain: -16.2, writeDate: '2025-01-08' },
  { name: 'sparse', rates: [{ base_currency: 'USD', rate_date: '2025-01-05', rate: 1.5 }],
    proceeds: 18, basis: 27.27, gain: -9.27, writeDate: '2025-01-01' },
])('mixed accounts with a partial loss and $name FX cache', async ({ rates, proceeds, basis, gain, writeDate }) => {
  const { result, reads, writes, providerCalls } = await report([partialSale, reinvest, purchase, held], rates)
  const totals = { proceeds_cad: proceeds, cost_basis_cad: basis, realized_pnl_cad: gain }
  expect(result).toEqual({ rows: [{
    trade_date: partialSale.trade_date, account_type_id: '7', account_name: 'Investment Account',
    ticker: 'ACME', quantity_sold: 3, ...totals,
  }], totals })
  expect(reads.sort()).toEqual([
    'EUR lte.2025-01-08', 'EUR lte.2025-01-08 earliest',
    'USD gte.2025-01-01 lte.2025-01-08', 'USD lt.2025-01-01', `USD lte.${writeDate}`,
  ])
  expect(writes.sort()).toEqual(['EUR 2025-01-08', `USD ${writeDate}`])
  expect(providerCalls).toBe(2)
})

test('keeps the original USD series when only the held account trades in the sold security’s quote currency', async () => {
  const { result, reads, writes } = await report([
    { ...partialSale, trade_currency: 'CAD' }, { ...purchase, trade_currency: 'CAD' },
    { ...held, trade_currency: 'USD' },
  ])
  expect(result.totals.realized_pnl_cad).toBe(-18)
  expect(reads.sort()).toEqual(['USD gte.2025-01-01 lte.2025-01-08', 'USD lt.2025-01-01', 'USD lte.2025-01-08'])
  expect(writes).toEqual(['USD 2025-01-08'])
})

test('preserves chronological scalar cache priming for a shared quote-only currency', async () => {
  const { result, reads, writes } = await report([
    { ...partialSale, trade_currency: 'CAD' }, { ...purchase, trade_currency: 'CAD' },
    { ...held, trade_currency: 'CAD' },
  ])
  expect(result.totals.realized_pnl_cad).toBe(-18)
  expect(reads).toEqual(['USD lte.2025-01-01', 'USD lte.2025-01-03', 'USD lte.2025-01-08'])
  expect(writes).toEqual(['USD 2025-01-01'])
})

test('future sales keep the scalar lookup after the FX series ends', async () => {
  const { result, reads, writes, providerCalls } = await report([
    { ...partialSale, trade_date: '2025-01-10' }, purchase, held,
  ], [{ base_currency: 'USD', rate_date: '2024-12-01', rate: 1.5 }])
  expect(result.totals).toEqual({ proceeds_cad: 12.96, cost_basis_cad: 45, realized_pnl_cad: -32.04 })
  expect(reads.filter((read) => read.startsWith('USD')).sort()).toEqual([
    'USD gte.2025-01-01 lte.2025-01-08', 'USD lt.2025-01-01', 'USD lte.2025-01-08',
  ])
  expect(writes).toEqual(['EUR 2025-01-08', 'USD 2025-01-08'])
  expect(providerCalls).toBe(2)
})

test('a later EUR sale uses the rate primed by the earlier mixed report', async () => {
  const cache: Rate[] = []
  await report([held, purchase, reinvest, partialSale], cache)
  const eurSale = { ...partialSale, account_type_id: 8, trade_currency: 'EUR', quantity: 1, unit_price: 15 }
  const { result } = await report([held, eurSale], cache)
  expect(result.totals).toEqual({ proceeds_cad: 15.15, cost_basis_cad: 10.1, realized_pnl_cad: 5.05 })
})

test.each([
  ['2024-12-31', []], ['2025-01-01', []], ['2025-01-05', ['EUR 2025-01-01']],
])('warms a held-only currency with its first cached rate on %s', async (rate_date, expectedWrites) => {
  const { writes, reads } = await report([held, purchase, partialSale], [
    { base_currency: 'EUR', rate_date, rate: 1.4 }, { base_currency: 'USD', rate_date: '2024-12-01', rate: 1.3 },
  ])
  expect(writes).toEqual(expectedWrites)
  expect(reads).toHaveLength(3 + expectedWrites.length)
})
