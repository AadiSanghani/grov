// Run with Node 22.15+ and --experimental-strip-types --test.
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { createClient } from '@supabase/supabase-js'

const stub = source => ({ url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true })
registerHooks({
  resolve(name, context, next) {
    if (name === 'yahoo-finance2') return stub(`export default class {
      quote() { return { regularMarketPrice: 100, currency: 'USD' } }
      chart(...args) { return globalThis.chart(...args) }
    }`)
    if (name === '@/ssr/client') return stub('export function createServerSupabaseClient() { throw Error("Expected fixture client") }')
    if (name.startsWith('@/lib/')) return { url: new URL('../' + name.slice(2) + '.ts', import.meta.url).href, shortCircuit: true }
    if (name === './utils' && context.parentURL.endsWith('.ts')) {
      return { url: new URL('./utils.ts', context.parentURL).href, shortCircuit: true }
    }
    return next(name, context)
  },
})

const { warmInvestmentMarketCaches, refreshQuoteAndRecentHistory } = await import('../lib/investments/market-data.ts')
const security = { id: '1', ticker: 'A', yahoo_symbol: 'A', quote_currency: 'USD', name: null, asset_type: 'stock' }
const today = '2026-06-16'

for (const scenario of ['fresh', 'extended', 'provider failure', 'write failure', 'empty provider', 'initial read failure', 'merged read failure']) {
  test(scenario, async t => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse(today) })
    const errors = t.mock.method(console, 'error', () => {})
    for (const warm of [true, false]) {
      errors.mock.resetCalls()
      const requests = []
      const stale = scenario !== 'fresh'
      const rows = [{ security_id: 1, price_date: stale ? '2026-06-01' : today, close_price: 90, quote_currency: 'USD' }]
      const writes = []
      const chart = t.mock.fn(() => {
        if (scenario === 'provider failure') throw Error('provider offline')
        return { quotes: scenario === 'empty provider' ? [] : [{ date: new Date(today), close: 100 }] }
      })
      globalThis.chart = chart
      const client = createClient('https://fixture.invalid', 'fixture-key', {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { fetch: async (input, init) => {
          const url = new URL(input)
          const table = url.pathname.split('/').at(-1)
          if (table === 'investment_quotes_cache') {
            requests.push('quote ' + init.method)
            return new Response(null, { status: 201 })
          }
          const rpc = table === 'get_investment_history'
          if (rpc || (table === 'investment_history_cache' && init.method === 'GET')) {
            requests.push('read history')
            if (scenario === 'initial read failure' || (scenario === 'merged read failure' && rows.length > 1)) {
              return Response.json({ message: 'read failed' }, { status: 400 })
            }
            return Response.json(rpc ? { 1: rows.map(row => ({
              date: row.price_date, close: row.close_price, currency: row.quote_currency,
            })) } : rows)
          }
          requests.push(table + ' ' + init.method)
          const [row] = JSON.parse(init.body)
          writes.push({ conflict: url.searchParams.get('on_conflict'), row })
          if (scenario === 'write failure') return Response.json({ message: 'write failed' }, { status: 400 })
          rows.push(row)
          return new Response(null, { status: 201 })
        } },
      })
      const options = { supabaseClient: client }
      const result = warm ? warmInvestmentMarketCaches([security], options) : refreshQuoteAndRecentHistory(security, options)
      if (scenario === 'initial read failure') await assert.rejects(result, { message: 'read failed' })
      else assert.deepEqual(await result, warm ? undefined : { quoteUpdated: true, historyPoints: scenario === 'extended' ? 2 : 1 })

      const fetchHistory = stale && scenario !== 'initial read failure'
      const writeHistory = fetchHistory && !['empty provider', 'provider failure'].includes(scenario)
      const readMerged = !warm && fetchHistory && !['write failure', 'provider failure'].includes(scenario)
      assert.equal(chart.mock.callCount(), Number(fetchHistory))
      if (fetchHistory) assert.deepEqual(chart.mock.calls[0].arguments, ['A', {
        period1: '2026-05-29', period2: '2026-06-18', interval: '1d',
      }])
      assert.deepEqual(writes, writeHistory ? [{ conflict: 'security_id,price_date', row: {
        security_id: 1, price_date: today, close_price: 100, quote_currency: 'USD',
        source: 'yahoo', payload: null, updated_at: new Date().toISOString(),
      } }] : [])
      assert.deepEqual(requests, [
        'quote POST', 'read history',
        ...(writeHistory ? ['investment_history_cache POST'] : []),
        ...(readMerged ? ['read history'] : []),
      ])
      assert.equal(errors.mock.callCount(), Number(['write failure', 'provider failure'].includes(scenario) || (!warm && scenario === 'merged read failure')))
      if (warm) t.diagnostic(requests.join(', '))
    }
  })
}
