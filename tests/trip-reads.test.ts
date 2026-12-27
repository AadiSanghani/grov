import { createClient } from '@supabase/supabase-js'
import { expect, test, vi } from 'vitest'
import { createServerSupabaseClient } from '@/ssr/client'
import { getTripDetail, getTripDetailPageData, getTripsWithMetrics } from '@/lib/trips'
import { getTripSharedLedger } from '@/lib/trip-shared-ledger'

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

function mockRest(respond: (table: string, params: URLSearchParams) => Response | Promise<Response>) {
  mockFixtureFetch(async input => {
    const url = new URL(String(input))
    return respond(url.pathname.split('/').pop()!, url.searchParams)
  })
}

function respond(trips: Response[], links: Response[]) {
  const requests: URLSearchParams[] = []
  mockRest((table, params) => {
    requests.push(params)
    expect(params.get('user_id')).toBe('eq.owner')
    if (table === 'trips') return trips.shift()!
    expect(table).toBe('trip_transactions')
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
  await expect(getTripDetailPageData(0)).rejects.toThrow('Invalid trip id')
  await expect(getTripSharedLedger('bad')).rejects.toThrow('Invalid trip id')
  session.userId = null
  try {
    await expect(getTripDetail(1)).rejects.toThrow('User not authenticated')
    await expect(getTripDetailPageData(1)).rejects.toThrow('User not authenticated')
    await expect(getTripSharedLedger(1)).rejects.toThrow('User not authenticated')
    await expect(getTripsWithMetrics()).rejects.toThrow('User not authenticated')
  } finally {
    session.userId = 'owner'
  }
  expect(fetch).not.toHaveBeenCalled()
})

const entry = {
  id: 2, trip_id: 1, user_id: 'owner', source: 'import', entry_kind: 'expense',
  date: '2025-01-01', currency: 'CAD', self_share: 8, self_net: 2,
}
const batch = { id: 3, file_name: 'trip.csv', self_participant: 'Me', currency: 'CAD', status: 'imported', row_count: 1 }

function holdTripRequests() {
  const requests: string[] = []
  const pending = new Map<string, (response: Response) => void>()
  mockRest((table, params) => {
    const key = table === 'trips' && params.get('select') === 'id' ? 'ownership' : table
    requests.push(key)
    expect(params.get('user_id')).toBe('eq.owner')
    if (table === 'trips') {
      expect(params.get('id')).toBe('eq.1')
    } else if (table === 'trip_transactions') {
      expect(params.get('trip_id')).toBe('eq.1')
      expect(params.get('transactions.user_id')).toBe('eq.owner')
    } else {
      expect(params.get('trip_id')).toBe('eq.1')
      if (table === 'trip_import_batches') {
        expect(params.get('select')).toBe('id,file_name,self_participant,currency,status,row_count')
      }
    }
    return new Promise(resolve => pending.set(key, resolve))
  })
  return {
    async round(...tables: string[]) {
      await vi.waitFor(() => expect(requests.slice().sort()).toEqual(tables.sort()))
      requests.length = 0
    },
    reply(table: string, response: Response) {
      pending.get(table)!(response)
      pending.delete(table)
    },
    requests,
  }
}

test('separate detail and ledger actions require two owner checks in five requests', async () => {
  const db = holdTripRequests()
  const result = Promise.all([getTripDetail(1), getTripSharedLedger(1)])
  await db.round('trips', 'ownership', 'trip_transactions')
  db.reply('trips', Response.json(trip))
  db.reply('trip_transactions', page([]))
  db.reply('ownership', Response.json({ id: 1 }))
  await db.round('trip_shared_entries', 'trip_import_batches')
  db.reply('trip_shared_entries', Response.json([entry]))
  db.reply('trip_import_batches', Response.json([batch]))
  const [, ledger] = await result
  expect(ledger.summary.myTripSpend).toBe(8)
})

test.each(['complete', 'trip_shared_entries', 'trip_import_batches'])(
  'page reads four scoped resources in two rounds with schema %s', async (missing) => {
    const db = holdTripRequests()
    async function readPage(missingTable?: string) {
      const result = getTripDetailPageData('1')
      await db.round('trips', 'trip_transactions')
      db.reply('trips', Response.json(trip))
      // Keep links pending: neither ledger query depends on their completion.
      await db.round('trip_shared_entries', 'trip_import_batches')
      db.reply('trip_transactions', page([{ id: 1, trip_id: 1, transactions: transaction }]))
      for (const [table, rows] of [['trip_shared_entries', [entry]], ['trip_import_batches', [batch]]] as const) {
        db.reply(table, table === missingTable
          ? Response.json({ code: 'PGRST205', message: 'table missing' }, { status: 404 })
          : Response.json(rows))
      }
      return result
    }

    const result = await readPage(missing)
    expect(result.metrics).toMatchObject({ transactionCount: 1, totalSpend: 12 })
    if (missing !== 'complete') {
      expect(result.sharedLedger).toMatchObject({
        entries: [], batches: [], summary: { importedRows: 0, myTripSpend: 0, currency: null },
      })
    }
    const ledger = missing === 'complete' ? result.sharedLedger : (await readPage()).sharedLedger
    expect(ledger).toMatchObject({
      entries: [{ id: '2' }], batches: [{ id: '3' }],
      summary: { importedRows: 1, myTripSpend: 8, paidByMe: 10, currency: 'CAD' },
    })
    expect(db.requests).toEqual([])
  },
)

test.each([undefined, { ...trip, user_id: 'other' }])(
  'missing and foreign trips stop before ledger reads', async (row) => {
    const requests: string[] = []
    mockRest((table, params) => {
      requests.push(table)
      if (table === 'trips') {
        const visible = row && params.get('user_id') === 'eq.' + row.user_id
        return Response.json(visible ? row : null)
      }
      return page([])
    })
    await expect(getTripDetailPageData(1)).rejects.toThrow('Trip not found')
    expect(requests.sort()).toEqual(['trip_transactions', 'trips'])
    requests.length = 0
    await expect(getTripSharedLedger(1)).rejects.toThrow('Trip not found')
    expect(requests).toEqual(['trips'])
  },
)

test('a ledger read failure rejects the complete page', async () => {
  const db = holdTripRequests()
  const result = getTripDetailPageData(1)
  await db.round('trips', 'trip_transactions')
  db.reply('trips', Response.json(trip))
  db.reply('trip_transactions', page([]))
  await db.round('trip_shared_entries', 'trip_import_batches')
  db.reply('trip_shared_entries', Response.json([]))
  db.reply('trip_import_batches', Response.json({ message: 'read failed' }, { status: 400 }))
  await expect(result).rejects.toMatchObject({ message: 'read failed' })
})
