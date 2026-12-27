// @vitest-environment node
import { createClient } from '@supabase/supabase-js'
import { expect, it, vi } from 'vitest'
import { getOrCreateSecurityByTicker } from '@/lib/investments/securities'
import { createServerSupabaseClient } from '@/ssr/client'

vi.mock('@/ssr/client', () => ({ createServerSupabaseClient: vi.fn() }))

const alias = { id: 1, ticker: 'ALIAS', yahoo_symbol: 'SHOP.TO', name: null, asset_type: 'stock', quote_currency: 'CAD' }
const exact = { ...alias, id: 2, ticker: 'SHOP', yahoo_symbol: 'SHOP' }

it.each([
  { rows: [alias], total: 1, expected: alias, reads: 1 },
  { rows: [alias, exact], total: 2, expected: exact, reads: 1 },
  { rows: [exact], total: 2, expected: exact, reads: 1 },
  { rows: [alias], total: 2, expected: exact, reads: 2 },
])('resolves $rows.length visible of $total matches in $reads reads', async ({ rows, total, expected, reads }) => {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json(rows, { headers: { 'Content-Range': `0-${rows.length - 1}/${total}` } }))
    .mockResolvedValueOnce(Response.json([exact]))
  vi.mocked(createServerSupabaseClient).mockReturnValue(createClient('http://localhost', 'test', { global: { fetch } }))

  const result = await getOrCreateSecurityByTicker({ ticker: ' shop ', yahooSymbol: ' shop.to ' })

  expect(result).toEqual({ ...expected, id: String(expected.id) })
  expect(fetch).toHaveBeenCalledTimes(reads)
  const [url, options] = fetch.mock.calls[0]
  expect(new URL(String(url)).searchParams.get('or')).toBe('(ticker.eq."SHOP",yahoo_symbol.eq."SHOP.TO")')
  expect(new Headers(options?.headers).get('prefer')).toContain('count=exact')
  if (reads === 2) {
    const params = new URL(String(fetch.mock.calls[1][0])).searchParams
    expect(params.get('ticker')).toBe('eq.SHOP')
    expect(params.has('or')).toBe(false)
  }
})

it('quotes punctuation in both operands of the PostgREST filter', async () => {
  const ticker = 'A,B(C)'
  const yahooSymbol = String.raw`X"Y\Z`
  const row = { ...exact, ticker, yahoo_symbol: yahooSymbol }
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json([row]))
  vi.mocked(createServerSupabaseClient).mockReturnValue(createClient('http://localhost', 'test', { global: { fetch } }))

  await getOrCreateSecurityByTicker({ ticker, yahooSymbol })

  const params = new URL(String(fetch.mock.calls[0][0])).searchParams
  expect(params.get('or')).toBe(String.raw`(ticker.eq."A,B(C)",yahoo_symbol.eq."X\"Y\\Z")`)
})
