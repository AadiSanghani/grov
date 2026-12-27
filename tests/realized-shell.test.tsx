import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { InvestmentsRealizedShell } from '@/components/investments/realized-shell'
import { getInvestmentAccounts } from '@/lib/investments/accounts'
import { getInvestmentRealizedData } from '@/lib/investments/portfolio'

vi.mock('@/lib/investments/accounts', () => ({ getInvestmentAccounts: vi.fn() }))
vi.mock('@/lib/investments/portfolio', () => ({ getInvestmentRealizedData: vi.fn() }))

function result(ticker: string, gain: number) {
  const totals = { proceeds_cad: 100 + gain, cost_basis_cad: 100, realized_pnl_cad: gain }
  return {
    totals,
    rows: [{ ticker, trade_date: '2025-01-01', account_type_id: '1', account_name: 'Sample', quantity_sold: 1, ...totals }],
  }
}

async function tick(ms: number) {
  await act(() => vi.advanceTimersByTimeAsync(ms))
}

function typeTicker(value: string) {
  const input = screen.getByLabelText('Ticker')
  fireEvent.change(input, { target: { value } })
  expect(input).toHaveValue(value.toUpperCase())
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.mocked(getInvestmentAccounts).mockResolvedValue([])
  vi.mocked(getInvestmentRealizedData).mockImplementation(async filters =>
    filters?.ticker === 'AAPL' ? result('AAPL', 40) : result('OTHER', 10))
})

afterEach(() => { vi.useRealTimers() })

it('groups rapid ticker edits into one refresh of accounts, rows and totals', async () => {
  render(<InvestmentsRealizedShell />)
  expect(getInvestmentRealizedData).toHaveBeenCalledTimes(1)
  await tick(0)
  for (const prefix of ['a', 'aa', 'aap', 'aapl']) {
    typeTicker(prefix)
    await tick(40)
  }
  await tick(209)
  expect(getInvestmentRealizedData).toHaveBeenCalledTimes(1)
  await tick(1)
  expect(vi.mocked(getInvestmentRealizedData).mock.calls.map(([filters]) => filters?.ticker)).toEqual([undefined, 'AAPL'])
  expect(getInvestmentAccounts).toHaveBeenCalledTimes(2)
  expect(screen.getByRole('cell', { name: 'AAPL' })).toBeVisible()
  expect(screen.queryByText('OTHER')).toBeNull()
  expect(screen.getAllByText('+$40.00')).toHaveLength(2)
})

it('uses the pending ticker immediately on account and date changes', async () => {
  const sample = { id: '1', account_name: 'Sample', account_subtype: 'brokerage', base_currency: 'CAD' }
  vi.mocked(getInvestmentAccounts).mockResolvedValueOnce([sample]).mockResolvedValue([{ ...sample, account_name: 'Renamed' }])
  render(<InvestmentsRealizedShell />)
  await tick(0)

  typeTicker('aa')
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' })
  fireEvent.click(screen.getByRole('option', { name: 'Sample' }))
  expect(getInvestmentRealizedData).toHaveBeenLastCalledWith(expect.objectContaining({ accountTypeId: '1', ticker: 'AA' }))
  await tick(0)
  expect(screen.getByRole('combobox')).toHaveTextContent('Renamed')

  typeTicker('aap')
  fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2025-01-01' } })
  expect(getInvestmentRealizedData).toHaveBeenLastCalledWith(expect.objectContaining({ ticker: 'AAP', startDate: '2025-01-01' }))
  typeTicker('aapl')
  fireEvent.change(screen.getByLabelText('End date'), { target: { value: '2025-01-31' } })
  expect(getInvestmentRealizedData).toHaveBeenLastCalledWith({
    accountTypeId: '1', ticker: 'AAPL', startDate: '2025-01-01', endDate: '2025-01-31',
  })
  await tick(250)
  expect(getInvestmentAccounts).toHaveBeenCalledTimes(4)
  expect(getInvestmentRealizedData).toHaveBeenCalledTimes(4)
})

it('ignores an obsolete response during the delay and retries the latest ticker immediately', async () => {
  const pending = Promise.withResolvers<ReturnType<typeof result>>()
  vi.mocked(getInvestmentRealizedData)
    .mockResolvedValueOnce(result('OTHER', 10))
    .mockReturnValueOnce(pending.promise)
    .mockRejectedValueOnce(new Error('Connection lost'))
  render(<InvestmentsRealizedShell />)
  await tick(0)
  typeTicker('A')
  await tick(250)
  typeTicker('AA')
  await act(async () => pending.resolve(result('STALE', 99)))
  expect(screen.queryByText('STALE')).toBeNull()
  await tick(250)
  expect(screen.getByRole('alert')).toHaveTextContent('Connection lost')
  expect(screen.getByRole('cell', { name: 'OTHER' })).toBeVisible()
  expect(screen.getAllByText('+$10.00')).toHaveLength(2)

  typeTicker('AAPL')
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(getInvestmentRealizedData).toHaveBeenLastCalledWith(expect.objectContaining({ ticker: 'AAPL' }))
  await tick(250)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByRole('cell', { name: 'AAPL' })).toBeVisible()
  expect(screen.getAllByText('+$40.00')).toHaveLength(2)
  expect(getInvestmentRealizedData).toHaveBeenCalledTimes(4)
  expect(getInvestmentAccounts).toHaveBeenCalledTimes(4)
})

it('cancels pending ticker work when leaving the page', async () => {
  const view = render(<InvestmentsRealizedShell />)
  await tick(0)
  typeTicker('AAPL')
  view.unmount()
  await tick(250)
  expect(getInvestmentAccounts).toHaveBeenCalledTimes(1)
  expect(getInvestmentRealizedData).toHaveBeenCalledTimes(1)
})
