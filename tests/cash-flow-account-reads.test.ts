// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { createClient } from '@supabase/supabase-js'
import { getCashFlowReport } from '@/lib/cash-flow-report'

const { auth } = vi.hoisted(() => ({ auth: vi.fn() }))
vi.mock('@clerk/nextjs/server', () => ({ auth }))
vi.mock('@/ssr/client', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/ssr/client')>(),
  createServerSupabaseClient: () => createClient('http://fixture.local', 'test-key'),
}))

afterEach(() => vi.unstubAllGlobals())

it('requires an authenticated owner before either reader queries', async () => {
  auth.mockResolvedValue({ userId: null })
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  await expect(getCashFlowReport('2026-01-01', '2026-12-31')).rejects.toThrow('User not authenticated')
  expect(fetch).not.toHaveBeenCalled()
})

it('rejects the report when a remaining account page disappears', async () => {
  auth.mockResolvedValue({ userId: 'owner' })
  const accountQueries: URL[] = []
  vi.stubGlobal('fetch', async (input: string) => {
    const url = new URL(input)
    expect(url.searchParams.get('user_id')).toBe('eq.owner')
    if (url.pathname.endsWith('/transactions')) {
      return Response.json([], { headers: { 'content-range': '*/0' } })
    }
    accountQueries.push(url)
    const first = accountQueries.length === 1
    return Response.json(first ? [{ id: 7, account_name: 'Checking' }] : [], {
      headers: { 'content-range': first ? '0-0/2' : '*/0' },
    })
  })
  await expect(getCashFlowReport('2026-01-01', '2026-12-31')).rejects.toThrow('Incomplete cash flow account page')
  expect(accountQueries).toHaveLength(2)
  for (const { searchParams } of accountQueries) {
    expect(searchParams.get('select')).toBe('id,account_name,account_type,account_subtype,category')
    expect(searchParams.get('order')).toBe('id.asc')
    expect(searchParams.has('archived_at')).toBe(false)
  }
  expect(accountQueries[1].searchParams.get('id')).toBe('gt.7')
})

it('returns graph and metric totals without serializing private input fields', async () => {
  auth.mockResolvedValue({ userId: 'private-owner' })
  vi.stubGlobal('fetch', async (input: string) => {
    const url = new URL(input)
    const rows = url.pathname.endsWith('/transactions') ? [{
      id: 1, user_id: 'private-owner', transaction_type: 'outgoing', amount: 12.34,
      category: 'Coffee', merchant: 'private-merchant', date: '2026-01-01', notes: 'private-note',
    }] : []
    return Response.json(rows, { headers: { 'content-range': rows.length ? '0-0/1' : '*/0' } })
  })
  const report = await getCashFlowReport('2026-01-01', '2026-12-31')
  expect(Object.keys(report).sort()).toEqual(['graph', 'summary'])
  expect(report.summary.spending).toBe(12.34)
  expect(JSON.stringify(report)).not.toMatch(/private-/)
})
