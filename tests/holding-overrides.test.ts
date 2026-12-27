// @vitest-environment node
import { createClient } from '@supabase/supabase-js'
import { expect, it, vi } from 'vitest'

import { upsertInvestmentHoldingOverride } from '@/lib/investments/holding-overrides'
import { getOrCreateSecurityByTicker } from '@/lib/investments/securities'

vi.mock('@/lib/investments/securities', () => ({
  getOrCreateSecurityByTicker: vi.fn(async () => ({ id: '8' })),
}))
vi.mock('@/ssr/client', () => ({
  requireUserId: async () => 'owner',
  createServerSupabaseClient: () => client,
}))

const request = vi.fn<typeof fetch>()
const client = createClient('https://example.test', 'test-key', {
  accessToken: async () => null,
  global: { fetch: request },
})

it.each([
  { original: '1', display: '1', reads: ['1'], allowed: true },
  { original: '1', display: '2', reads: ['1', '2'], allowed: true },
  { original: '3', display: '3', reads: ['3'], allowed: false },
  { original: '3', display: '2', reads: ['3'], allowed: false },
  { original: '1', display: '3', reads: ['1', '3'], allowed: false },
  { original: '1', display: '4', reads: ['1', '4'], allowed: false },
])('checks ownership before saving override $original → $display', async ({ original, display, reads, allowed }) => {
  const accounts = [
    { id: '1', user_id: 'owner', archived_at: null },
    { id: '2', user_id: 'owner', archived_at: null },
    { id: '3', user_id: 'other', archived_at: null },
    { id: '4', user_id: 'owner', archived_at: '2025-01-01' },
  ]
  const ownershipReads: string[] = []
  const upserts: unknown[] = []
  request.mockImplementation(async (url, init) => {
    const { pathname, searchParams } = new URL(String(url))
    if (pathname === '/rest/v1/account_types') {
      expect(init?.method).toBe('GET')
      expect(searchParams.get('account_type')).toBe('eq.Investments')
      expect(searchParams.get('user_id')).toBe('eq.owner')
      expect(searchParams.get('archived_at')).toBe('is.null')
      const id = searchParams.get('id')?.slice(3) ?? ''
      ownershipReads.push(id)
      return Response.json(accounts.filter(row => row.id === id && row.user_id === 'owner' && row.archived_at === null))
    }
    expect(pathname).toBe('/rest/v1/investment_holding_overrides')
    expect(init?.method).toBe('POST')
    const payload = JSON.parse(String(init?.body))
    upserts.push(payload)
    return Response.json({ ...payload, id: 9 })
  })

  const save = upsertInvestmentHoldingOverride({
    account_type_id: original, override_account_type_id: display, security_id: '7',
    ticker: 'ABC', quantity: 3, avg_cost: 20, currency: 'CAD',
  })
  if (allowed) {
    await expect(save).resolves.toMatchObject({ id: '9', account_type_id: original, override_account_type_id: display })
    expect(upserts).toHaveLength(1)
  } else {
    await expect(save).rejects.toThrow('Investment account not found')
    expect(getOrCreateSecurityByTicker).not.toHaveBeenCalled()
    expect(upserts).toHaveLength(0)
  }
  expect(ownershipReads).toEqual(reads)
})
