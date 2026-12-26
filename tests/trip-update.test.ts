// @vitest-environment node
import { createClient } from '@supabase/supabase-js'
import { expect, it, vi } from 'vitest'
import { updateTrip } from '@/lib/trips'
import { parseLocalDate } from '@/lib/utils'
import { createServerSupabaseClient } from '@/ssr/client'

vi.mock('server-only', () => ({}))
vi.mock('@clerk/nextjs/server', () => ({ auth: async () => ({ userId: 'owner' }) }))
vi.mock('@/ssr/client', () => ({ createServerSupabaseClient: vi.fn() }))

const original = { id: 7, user_id: 'owner', name: 'Original', start_date: '2026-05-01', end_date: '2026-05-10' }
const complete = { name: '  Holiday  ', start_date: '2026-06-01', end_date: '2026-06-10' }
const writeError = { code: '42501', message: 'Write denied' }
const dateError = { code: '22008', message: 'Date out of range' }

function serve(owner: string | null = 'owner', failure?: 'read' | 'write' | 'empty') {
  const row = { ...original, user_id: owner }
  const methods: string[] = []
  const client = createClient('https://example.test', 'synthetic-key', {
    accessToken: async () => 'test',
    global: { fetch: async (url, options) => {
      const { pathname, searchParams } = new URL(String(url))
      const method = options?.method ?? 'GET'
      methods.push(method)
      expect(pathname).toBe('/rest/v1/trips')
      expect(searchParams.get('id')).toBe('eq.7')
      expect(searchParams.get('user_id')).toBe('eq.owner')
      const patch = method === 'PATCH' ? JSON.parse(String(options?.body)) : null
      if (patch) {
        expect(searchParams.get('select')).toBe('*')
        expect(new Headers(options?.headers).get('Prefer')).toContain('return=representation')
        if (failure === 'write') return Response.json(writeError, { status: 403 })
        if (patch.start_date === '2026-02-30') return Response.json(dateError, { status: 400 })
        if (failure === 'empty') return new Response(null, { status: 204 })
      } else if (failure === 'read') {
        return Response.json({ message: 'Read failed' }, { status: 500 })
      }
      if (row.user_id !== 'owner') {
        return Response.json({ code: 'PGRST116', details: 'The result contains 0 rows' }, { status: 406 })
      }
      if (patch) Object.assign(row, patch)
      return Response.json(row)
    } },
  })
  vi.mocked(createServerSupabaseClient).mockReturnValue(client)
  return { methods, row }
}

it('returns the updated owned row with one request, including when dates are cleared', async () => {
  for (const dates of [complete, { ...complete, start_date: null, end_date: null }]) {
    const { methods, row } = serve()
    const result = await updateTrip('7', dates)
    expect(methods).toEqual(['PATCH'])
    expect(row).toMatchObject({ ...dates, name: 'Holiday', updated_at: expect.any(String) })
    expect(result).toMatchObject({
      id: '7', user_id: 'owner', name: 'Holiday', updated_at: expect.any(Date),
      start_date: dates.start_date && parseLocalDate(dates.start_date),
      end_date: dates.end_date && parseLocalDate(dates.end_date),
    })
  }
})

it('merges omitted and undefined fields, while an explicit null clears only that date', async () => {
  for (const input of [{ name: 'New' }, { start_date: undefined, end_date: null }, {}]) {
    const { methods, row } = serve()
    const result = await updateTrip(7, input)
    expect(methods).toEqual(['GET', 'PATCH'])
    expect(row).toMatchObject({
      name: input.name ?? original.name, start_date: original.start_date,
      end_date: input.end_date === null ? null : original.end_date,
    })
    expect(result.name).toBe(row.name)
  }
})

it.each(['other', null])('rejects valid and invalid submissions for inaccessible owner %s', async owner => {
  for (const input of [complete, { name: 'New' }, { ...complete, name: ' ' },
    { ...complete, start_date: 'invalid' }, { ...complete, start_date: '2026-02-30' },
    { ...complete, end_date: '2026-05-01' }]) {
    const { row } = serve(owner)
    await expect(updateTrip(7, input)).rejects.toThrow('Trip not found')
    expect(row).toEqual({ ...original, user_id: owner })
  }
})

it('validates the merged range and preserves owned-trip validation and database errors', async () => {
  for (const [input, message] of [
    [{ ...complete, name: ' ' }, 'Trip name is required'],
    [{ ...complete, start_date: 'invalid' }, 'Invalid date input'],
    [{ ...complete, end_date: '2026-05-01' }, 'Trip start date cannot be after end date'],
    [{ start_date: '2026-05-11' }, 'Trip start date cannot be after end date'],
  ] as const) {
    const { methods } = serve()
    await expect(updateTrip(7, input)).rejects.toThrow(message)
    expect(methods).toEqual(['GET'])
  }
  serve()
  await expect(updateTrip(7, { ...complete, start_date: '2026-02-30' })).rejects.toMatchObject(dateError)
  for (const input of [complete, { name: 'New' }]) {
    serve('owner', 'write')
    await expect(updateTrip(7, input)).rejects.toMatchObject(writeError)
    serve('owner', 'empty')
    await expect(updateTrip(7, input)).rejects.toThrow('Failed to update trip')
  }
  serve('owner', 'read')
  await expect(updateTrip(7, { name: 'New' })).rejects.toThrow('Trip not found')
})
