// Run with Node >= 22.15: node --experimental-strip-types --test tests/quote-metadata.test.mjs
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { createClient } from '@supabase/supabase-js'

const mockModule = (source) => ({ url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true })
registerHooks({
  resolve(name, context, next) {
    if (name === 'yahoo-finance2') {
      return mockModule('export default class { quote() { return globalThis.fixtureQuote } chart() { throw Error("Unexpected chart") } }')
    }
    if (name === '@/ssr/client') {
      return mockModule('export function createServerSupabaseClient() { throw Error("Expected injected client") }')
    }
    if (name === '@/lib/investments/utils') {
      return { url: new URL('../lib/investments/utils.ts', import.meta.url).href, shortCircuit: true }
    }
    return next(name, context)
  },
})

const { refreshQuoteCacheForSecurity } = await import('../lib/investments/market-data.ts')
const asOf = '2026-06-16T13:30:00.000Z'
const security = { id: '42', ticker: 'MOCK', yahoo_symbol: 'MOCK', asset_type: 'stock', name: 'Original', quote_currency: 'USD' }

test('forced refresh upserts the quote and sends only changed metadata to PostgREST', async () => {
  const writes = []
  const client = createClient('https://db.invalid', 'synthetic', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const url = new URL(input)
        writes.push({
          table: url.pathname.split('/').at(-1),
          body: JSON.parse(init.body),
          id: url.searchParams.get('id'),
        })
        return new Response(null, { status: 204 })
      },
    },
  })

  const cases = [
    { longName: ' Original ', currency: 'usd' },
    { longName: null, currency: 'USD' },
    { longName: 'Filled', storedName: null, currency: 'USD', patch: { name: 'Filled' } },
    { longName: 'Renamed', currency: 'USD', patch: { name: 'Renamed' } },
    { longName: null, currency: 'CAD', patch: { quote_currency: 'CAD' } },
    { longName: 'Original', currency: 'CAD', patch: { quote_currency: 'CAD' } },
    { longName: 'Renamed', currency: 'CAD', patch: { name: 'Renamed', quote_currency: 'CAD' } },
    { longName: null, currency: null, storedCurrency: 'CAD', patch: { quote_currency: 'USD' } },
  ]
  for (const entry of cases) {
    const { longName, currency, storedName = security.name, storedCurrency = security.quote_currency, patch } = entry
    writes.length = 0
    globalThis.fixtureQuote = { regularMarketPrice: 102, regularMarketTime: new Date(asOf), longName, currency }
    const snapshot = await refreshQuoteCacheForSecurity(
      { ...security, name: storedName, quote_currency: storedCurrency }, { force: true, supabaseClient: client },
    )
    const expectedCurrency = (currency ?? 'USD').toUpperCase()
    assert.deepEqual(snapshot, {
      security_id: '42', price: 102, previous_close: null, quote_currency: expectedCurrency, as_of: asOf, source: 'yahoo', stale: false,
    })
    const expectedTables = patch ? ['investment_quotes_cache', 'investment_securities'] : ['investment_quotes_cache']
    assert.deepEqual(writes.map(write => write.table), expectedTables)
    assert.equal(writes[0].body.as_of, asOf)
    assert.equal(writes[0].body.price, 102)
    assert.equal(writes[0].body.quote_currency, expectedCurrency)
    assert.ok(Number.isFinite(Date.parse(writes[0].body.updated_at)))
    if (patch) {
      assert.equal(writes[1].id, 'eq.42')
      const { updated_at, ...fields } = writes[1].body
      assert.ok(Number.isFinite(Date.parse(updated_at)))
      assert.deepEqual(fields, patch)
    }
  }
})
