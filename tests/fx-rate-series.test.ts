import { createClient } from '@supabase/supabase-js'
import { expect, test, vi } from 'vitest'
import { getFxRateSeries } from '@/lib/investments/fx'

vi.mock('@/ssr/client', () => ({ createServerSupabaseClient: vi.fn() }))

test('uses a cached zero on the start date and carries it forward with only two reads', async () => {
  const reads: string[] = []
  const client = createClient('https://example.test', 'synthetic-test-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input) => {
        const params = new URL(String(input)).searchParams
        reads.push(params.get('select')!)
        const rows = params.has('limit') ? [] : [
          { rate_date: '2025-01-01', rate: 0 },
          { rate_date: '2025-01-03', rate: '1.25' },
        ]
        return Response.json(rows)
      },
    },
  })

  const series = await getFxRateSeries('USD', 'CAD', '2025-01-01', '2025-01-03', { supabaseClient: client })

  expect([...series]).toEqual([
    ['2025-01-01', 0],
    ['2025-01-02', 0],
    ['2025-01-03', 1.25],
  ])
  expect(reads.sort()).toEqual(['rate', 'rate_date,rate'])
})
