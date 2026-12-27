// Run with Node >= 22.6: node --experimental-strip-types --test tests/data-reads.test.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { readPages } from '../lib/read-pages.ts'
import { recentTransactionsQuery } from '../lib/transaction-reads.ts'
import { createFxToCadResolver } from '../lib/investments/fx-resolver.ts'

test('keyset paging traverses a server cap smaller than the requested page size, past 1000 rows', async () => {
  const input = Array.from({ length: 1203 }, (_, id) => ({ id }))
  const seen = []
  const cursors = []
  for await (const page of readPages(async (after, limit) => {
    cursors.push(after?.id)
    return { data: input.filter((row) => !after || row.id > after.id).slice(0, Math.min(limit, 97)), error: null }
  })) seen.push(...page)
  assert.deepEqual(seen, input)
  assert.equal(cursors[1], 96)
  assert.equal(cursors.at(-1), 1202)
})

test('history paging propagates failures instead of returning partial or zero history', async () => {
  let calls = 0
  const failure = new Error('Database unavailable')
  await assert.rejects(async () => {
    for await (const page of readPages(async () => ++calls === 1
      ? { data: [{ id: 1 }], error: null }
      : { data: null, error: failure })) assert.equal(page.length, 1)
  }, failure)
  await assert.rejects(async () => {
    for await (const page of readPages(async () => ({ data: null, error: null }))) assert.fail(`Unexpected page: ${page}`)
  }, /Missing data/)
})

test('concurrent CAD valuations reuse same-date FX, preserve historical rates and isolate new requests', async () => {
  const calls = []
  const fetchRate = async (...args) => { calls.push(args); return 1.42 }
  const prefetched = new Map([['USD', new Map([['2025-01-01', 1.35]])]])
  const resolve = createFxToCadResolver(prefetched, fetchRate)
  assert.equal(await resolve(' cad ', '2025-01-01'), 1)
  assert.equal(await resolve(' usd ', '2025-01-01'), 1.35)
  assert.equal(calls.length, 0)
  assert.deepEqual(await Promise.all([
    resolve('USD', '2025-01-02'), resolve(' usd ', '2025-01-02'), resolve('USD', '2025-01-02'),
  ]), [1.42, 1.42, 1.42])
  assert.deepEqual(calls, [['USD', 'CAD', '2025-01-02']])
  await resolve('USD', '2025-01-03')
  await createFxToCadResolver(prefetched, fetchRate)('USD', '2025-01-02')
  assert.equal(calls.length, 3)
})

test('failed FX does not masquerade as a zero CAD value', async () => {
  const resolve = createFxToCadResolver(new Map(), async () => { throw new Error('FX unavailable') })
  await assert.rejects(resolve('USD', '2025-01-02'), /FX unavailable/)
})

test('the real Supabase builder sends the bounded user-scoped recent activity query', async () => {
  const { createClient } = await import('@supabase/supabase-js')
  let sentUrl
  const client = createClient('https://example.test', 'synthetic-test-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (url) => {
      sentUrl = new URL(url)
      return new Response('[]', { headers: { 'Content-Type': 'application/json' } })
    } },
  })
  const { error } = await recentTransactionsQuery(client, 'user-test')
  assert.equal(error, null)
  assert.equal(sentUrl.pathname, '/rest/v1/transactions')
  sentUrl.searchParams.sort()
  assert.deepEqual([...sentUrl.searchParams], [
    ['limit', '10'],
    ['order', 'date.desc.nullslast,created_at.desc.nullslast,id.desc'],
    ['select', '*'],
    ['user_id', 'eq.user-test'],
  ])
})
