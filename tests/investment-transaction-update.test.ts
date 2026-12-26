import { createClient } from '@supabase/supabase-js'
import { expect, test, vi } from 'vitest'
import { updateInvestmentTransaction } from '@/lib/investments/transactions'
import { createServerSupabaseClient } from '@/ssr/client'

vi.mock('@/ssr/client', () => ({
  createServerSupabaseClient: vi.fn(),
  requireUserId: async () => 'portfolio-owner',
}))

test('reports an absent trade from the user-scoped update and propagates other database errors', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({
      code: 'PGRST116',
      details: 'The result contains 0 rows',
      message: 'Cannot coerce the result to a single JSON object',
    }, { status: 406 }))
    .mockResolvedValueOnce(Response.json({ code: '42501', message: 'permission denied' }, { status: 403 }))
  vi.mocked(createServerSupabaseClient).mockReturnValue(createClient('https://example.test', 'test-key', {
    global: { fetch },
    auth: { persistSession: false, autoRefreshToken: false },
  }))

  await expect(updateInvestmentTransaction('42', { quantity: 3 })).rejects.toThrow('Investment transaction not found')
  await expect(updateInvestmentTransaction('42', { quantity: 3 })).rejects.toMatchObject({ code: '42501' })

  expect(fetch).toHaveBeenCalledTimes(2)
  for (const [input, init] of fetch.mock.calls) {
    const url = new URL(String(input))
    expect(init?.method).toBe('PATCH')
    expect(url.pathname).toBe('/rest/v1/investment_transactions')
    expect(url.searchParams.get('user_id')).toBe('eq.portfolio-owner')
    expect(url.searchParams.get('id')).toBe('eq.42')
  }
})
