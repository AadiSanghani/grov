import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

import { useInvestmentQuery } from '@/components/investments/use-investment-query'

it('retains the last result while loading and publishes only the latest request', async () => {
  const slow = Promise.withResolvers<string>()
  const latest = Promise.withResolvers<string>()
  const query = vi.fn<(range?: string) => Promise<string>>()
    .mockResolvedValueOnce('initial')
    .mockReturnValueOnce(slow.promise)
    .mockReturnValueOnce(latest.promise)
  const { result } = renderHook(() => useInvestmentQuery(query, 'Load failed'))
  await waitFor(() => expect(result.current.data).toBe('initial'))

  let first!: Promise<boolean>
  let second!: Promise<boolean>
  act(() => {
    first = result.current.loadData('1Y')
    second = result.current.loadData('1M')
  })
  expect(query).toHaveBeenLastCalledWith('1M')
  await act(async () => {
    slow.reject(new Error('stale error'))
    expect(await first).toBe(false)
  })
  expect(result.current).toMatchObject({ data: 'initial', loading: true, error: null })

  await act(async () => {
    latest.resolve('new result')
    expect(await second).toBe(true)
  })
  expect(result.current).toMatchObject({ data: 'new result', loading: false, error: null })
})

it('discards stale successes after changing the query and after unmount', async () => {
  const old = Promise.withResolvers<string>()
  const next = Promise.withResolvers<string>()
  const oldQuery = () => old.promise
  const nextQuery = () => next.promise
  const { result, rerender, unmount } = renderHook(
    (query) => useInvestmentQuery(query, 'Load failed'),
    { initialProps: oldQuery },
  )
  rerender(nextQuery)
  await act(async () => { old.resolve('stale success') })
  expect(result.current).toMatchObject({ data: null, loading: true, error: null })

  let retry!: Promise<boolean>
  act(() => { retry = result.current.loadData() })
  unmount()
  next.resolve('after unmount')
  expect(await retry).toBe(false)
})
