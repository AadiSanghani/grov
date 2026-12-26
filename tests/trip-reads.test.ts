import { createClient } from '@supabase/supabase-js'
import { expect, test, vi } from 'vitest'
import { createServerSupabaseClient } from '@/ssr/client'
import { getTripDetail, getTripsWithMetrics } from '@/lib/trips'

const session = vi.hoisted(() => ({ userId: 'owner' as string | null }))
vi.mock('server-only', () => ({}))
vi.mock('@clerk/nextjs/server', () => ({ auth: () => session }))
vi.mock('@/ssr/client', () => ({ createServerSupabaseClient: vi.fn() }))

const trip = { id: 1, user_id: 'owner', name: 'Test trip', created_at: null }
const transaction = { id: 10, amount: 20, spending_amount: 12, date: '2025-01-01', transaction_type: 'outgoing' }

function page(rows: unknown[], count = rows.length) {
  return Response.json(rows, { headers: { 'Content-Range': rows.length ? `0-${rows.length - 1}/${count}` : '*/0' } })
}

const summary = { ...trip, start_date: null, end_date: null, updated_at: null, total_spend: 12, transaction_count: 1, largest_expense: 12, days: 1 }

function mockFixtureFetch(fetch: typeof globalThis.fetch) {
  const client = createClient('https://example.test', 'test-key', {
    accessToken: async () => 'fixture',
    global: { fetch },
  })
  vi.mocked(createServerSupabaseClient).mockReturnValue(client)
}

test('list rejects a missing RPC and retries the same authenticated request after deployment', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({
      code: 'PGRST202', message: 'Could not find the function public.get_trip_list_summaries without parameters in the schema cache',
    }, { status: 404 }))
    .mockResolvedValueOnce(page([summary], 1))
    .mockResolvedValueOnce(Response.json([], { headers: { 'Content-Range': '0-0/1' } }))
  mockFixtureFetch(fetch)

  await expect(getTripsWithMetrics()).rejects.toMatchObject({ code: 'PGRST202' })
  expect(await getTripsWithMetrics()).toMatchObject([{ id: '1', metrics: {
    totalSpend: 12, transactionCount: 1, largestExpense: 12, avgPerDay: 12,
  } }])
  expect(await getTripsWithMetrics()).toEqual([])
  expect(fetch).toHaveBeenCalledTimes(3)
  for (const [url, init] of fetch.mock.calls) {
    expect(String(url)).toBe('https://example.test/rest/v1/rpc/get_trip_list_summaries')
    expect(init.method).toBe('POST')
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer fixture')
    expect(JSON.parse(init.body)).toEqual({})
  }
})

test.each([
  [401, 'PGRST301'], [403, '42501'], [500, '57014'], [404, 'PGRST205'],
])('list propagates HTTP %i (%s) without reading other endpoints', async (status, code) => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ code, message: 'fixture error' }, { status }))
  mockFixtureFetch(fetch)
  await expect(getTripsWithMetrics()).rejects.toMatchObject({ code })
  expect(fetch).toHaveBeenCalledTimes(1)
})

test('list rejects a dropped response and malformed successful data as a whole', async () => {
  const fetch = vi.fn().mockRejectedValueOnce(new TypeError('fetch failed'))
  mockFixtureFetch(fetch)
  await expect(getTripsWithMetrics()).rejects.toMatchObject({ message: expect.stringContaining('fetch failed') })

  for (const invalid of [
    Response.json([], { status: 404 }), // The SDK normalizes this legacy error to an empty array.
    Response.json({ rows: [] }, { headers: { 'Content-Range': '0-0/1' } }),
    page([summary, { ...summary, id: 2, total_spend: null }], 1),
    page([summary, { ...summary, id: 2, user_id: 'another owner' }], 1),
    page([summary, { ...summary, id: 2, start_date: '2026-02-31' }], 1),
    page([summary, summary], 1),
  ]) {
    fetch.mockResolvedValueOnce(invalid)
    await expect(getTripsWithMetrics()).rejects.toThrow('Invalid trip summaries')
  }
  expect(fetch).toHaveBeenCalledTimes(7)
})

function respond(trips: Response[], links: Response[]) {
  const requests: URLSearchParams[] = []
  mockFixtureFetch(async (input) => {
    const url = new URL(String(input))
    const params = url.searchParams
    requests.push(params)
    expect(params.get('user_id')).toBe('eq.owner')
    if (url.pathname === '/rest/v1/trips') return trips.shift()!
    expect(url.pathname).toBe('/rest/v1/trip_transactions')
    expect(params.get('select')).toBe('id,transactions!trip_transactions_transaction_id_fkey(*)')
    expect(params.get('transactions.user_id')).toBe('eq.owner')
    expect(params.get('order')).toBe('id.asc')
    return links.shift()!
  })
  return requests
}

test('detail reads trip and scoped links in two requests and sorts visible children across links', async () => {
  const requests = respond([Response.json(trip)], [page([
    { id: 1, trip_id: 1, transactions: transaction },
    { id: 2, trip_id: 1, transactions: null }, // Foreign child fails the embedded filter.
    { id: 3, trip_id: 1 }, // Missing child.
    { id: 4, trip_id: 1, transactions: { ...transaction, id: 11, date: '2025-02-01' } },
    { id: 5, trip_id: 1, transactions: { ...transaction, id: 9 } },
  ])])
  const detail = await getTripDetail(1)
  expect(detail.trip.id).toBe('1')
  expect(requests).toHaveLength(2)
  expect(requests.find(p => p.has('trip_id'))?.get('trip_id')).toBe('eq.1')
  expect(requests.find(p => p.has('id'))?.get('id')).toBe('eq.1')
  expect(detail.transactions.map(t => t.id)).toEqual(['11', '9', '10'])
  expect(detail.metrics).toMatchObject({ transactionCount: 3, totalSpend: 36, avgPerDay: 18, largestExpense: 12 })
})

test('detail advances past a capped page of invisible links', async () => {
  const requests = respond([Response.json(trip)], [
    page([{ id: 7, trip_id: 1, transactions: null }], 2),
    page([{ id: 8, trip_id: 1, transactions: transaction }]), page([]),
  ])
  expect((await getTripDetail(1)).metrics.totalSpend).toBe(12)
  expect(requests.filter(p => p.has('trip_id')).map(p => p.get('id'))).toEqual([null, 'gt.7', 'gt.8'])
})

test('a failed link continuation rejects the entire read', async () => {
  respond([Response.json(trip)], [
    page([{ id: 1, trip_id: 1, transactions: transaction }], 2),
    Response.json({ message: 'links unavailable' }, { status: 400 }),
  ])
  await expect(getTripDetail(1)).rejects.toMatchObject({ message: 'links unavailable' })
})

test('a missing owned trip rejects detail', async () => {
  mockFixtureFetch(async input => Response.json(String(input).includes('/trips?') ? null : []))
  await expect(getTripDetail(1)).rejects.toThrow('Trip not found')
})

test('invalid IDs and signed-out reads reject before sending a query', async () => {
  const fetch = vi.fn()
  mockFixtureFetch(fetch)
  await expect(getTripDetail(-1)).rejects.toThrow('Invalid trip id')
  session.userId = null
  try {
    await expect(getTripDetail(1)).rejects.toThrow('User not authenticated')
    await expect(getTripsWithMetrics()).rejects.toThrow('User not authenticated')
  } finally {
    session.userId = 'owner'
  }
  expect(fetch).not.toHaveBeenCalled()
})
