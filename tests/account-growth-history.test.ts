import { createClient } from '@supabase/supabase-js'
import { format } from 'date-fns'
import { expect, it, vi } from 'vitest'
import { getAccountGrowthHistory } from '@/lib/balances'
import { createServerSupabaseClient } from '@/ssr/client'

vi.mock('@clerk/nextjs/server', () => ({ auth: async () => ({ userId: 'owner' }) }))
vi.mock(import('@/ssr/client'), async (importOriginal) => ({
  ...await importOriginal(),
  createServerSupabaseClient: vi.fn(),
}))

const history = Array.from({ length: 1831 }, (_, i) => ({
  date: new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10),
  balance_amount: String(i - 1900),
}))
const start = history[1800].date
const end = history[1830].date

function serve(rows: typeof history, cap: number, failOnRequest = 0) {
  const counts = { requests: 0, rows: 0 }
  const client = createClient('https://example.test', 'test-key', {
    accessToken: async () => 'test',
    global: { fetch: async (url) => {
      const { pathname, searchParams: params } = new URL(String(url))
      expect(pathname).toBe('/rest/v1/account_daily_balances')
      expect(params.get('user_id')).toBe('eq.owner')
      expect(params.get('account_id')).toBe('eq.7')
      expect(params.get('select')).toBe('date,balance_amount')
      const filters = params.getAll('date')
      expect(filters.some(filter => filter.startsWith('lte.'))).toBe(true)
      counts.requests++
      if (counts.requests === failOnRequest) {
        return Response.json({ message: 'read failed' }, { status: 400 })
      }
      const matches = rows.filter(row => filters.every(filter => {
        const [op, date] = filter.split('.')
        if (op === 'lte') return row.date <= date
        if (op === 'lt') return row.date < date
        if (op === 'gt') return row.date > date
        throw new Error('Unexpected filter ' + filter)
      }))
      if (params.get('order') === 'date.desc') matches.reverse()
      const limit = Number(params.get('limit'))
      expect(Number.isInteger(limit) && limit > 0).toBe(true)
      const page = matches.slice(0, Math.min(cap, limit))
      counts.rows += page.length
      return Response.json(page)
    } },
  })
  vi.mocked(createServerSupabaseClient).mockReturnValue(client)
  return counts
}

it.each([500, 7])('bounds a 31-day chart and follows pages under a %i-row cap', async cap => {
  for (const hasOpening of [true, false]) {
    const rows = hasOpening ? history : history.slice(1801)
    const counts = serve(rows, cap)
    const chart = await getAccountGrowthHistory(7, start, end)
    const expected = history.slice(1800).map(row => {
      const date = format(new Date(row.date + 'T12:00:00Z'), 'yyyy-MM-dd')
      const balance = rows.findLast(entry => entry.date <= date)?.balance_amount
      return { date, balance: Number(balance) }
    }).filter(point => Number.isFinite(point.balance))
    expect(chart).toEqual(expected.map(({ date, balance }) => ({
      date, balance, growth_amount: balance - expected[0].balance,
      growth_pct: Math.round((balance - expected[0].balance) / Math.abs(expected[0].balance) * 10000) / 100,
    })))
    const transferred = hasOpening ? 31 : 30
    expect(counts).toEqual({
      rows: transferred,
      requests: Math.ceil(transferred / cap) + (hasOpening ? 0 : 1),
    })
  }
})

it('carries a sparse negative opening into partial monthly snapshots', async () => {
  serve([history[10], history[1829], history[1830]], 1)
  expect(await getAccountGrowthHistory(7, start, end, 'monthly')).toEqual([
    { date: '2024-12', balance: -1890, growth_amount: 0, growth_pct: 0 },
    { date: '2025-01', balance: -70, growth_amount: 1820, growth_pct: 96.3 },
  ])
})

it('propagates errors encountered fetching the opening balance', async () => {
  serve(history, 7, 2)
  await expect(getAccountGrowthHistory(7, start, end)).rejects.toMatchObject({ message: 'read failed' })
})

it('lets the chart handle an invalid start after reading valid database pages', async () => {
  serve(history, 7)
  expect(await getAccountGrowthHistory(7, 'invalid', end)).toEqual([])
})
