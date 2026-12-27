import { act, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import CashFlowPage from '@/app/reports/cash-flow/page'
import { buildSankeyData } from '@/lib/cash-flow-graph'
import { summarizeReport } from '@/lib/report-summary'

const actions = vi.hoisted(() => ({ report: vi.fn(), start: '2026-01-01' }))
vi.mock('@/lib/cash-flow-report', () => ({ getCashFlowReport: actions.report }))
vi.mock('@/app/reports/context', () => ({
  useReportsContext: () => ({ startDate: actions.start, endDate: '2026-12-31' }),
}))

function report(income: number) {
  return { summary: { ...summarizeReport([], {}), income }, graph: buildSankeyData([], {}) }
}

it('keeps the last completed period through failures and ignores a superseded retry', async () => {
  const oldRetry = Promise.withResolvers<ReturnType<typeof report>>()
  actions.report
    .mockResolvedValueOnce(report(123))
    .mockRejectedValueOnce(new Error('connection lost'))
    .mockReturnValueOnce(oldRetry.promise)
    .mockResolvedValueOnce(report(456))
  const page = render(<CashFlowPage />)
  expect(await screen.findByText('$123.00')).toBeVisible()
  actions.start = '2026-02-01'
  page.rerender(<CashFlowPage />)
  expect(await screen.findByRole('alert')).toBeVisible()
  expect(screen.getByText(/Showing previously loaded data: 2026-01-01/)).toBeVisible()

  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  actions.start = '2026-03-01'
  page.rerender(<CashFlowPage />)
  expect(await screen.findByText('$456.00')).toBeVisible()
  await act(async () => { oldRetry.resolve(report(987)) })
  expect(screen.getByText('$456.00')).toBeVisible()
  expect(screen.getByText(/Selected period: 2026-03-01/)).toBeVisible()
  expect(screen.queryByRole('alert')).toBeNull()
})
