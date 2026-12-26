import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { expect, it, vi } from 'vitest'
import { InvestmentsEquityShell } from '@/components/investments/equity-shell'
import { createEquityGrant, deleteEquityGrant, getEquityGrants, updateEquityGrant } from '@/lib/investments/equity'
import type { EquityGrant } from '@/lib/investments/types'

vi.mock('@/lib/investments/equity', () => ({
  getEquityGrants: vi.fn(), createEquityGrant: vi.fn(), updateEquityGrant: vi.fn(), deleteEquityGrant: vi.fn(),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

function grant(id: string): EquityGrant {
  return {
    id, user_id: 'owner', company_name: 'Company', grant_name: 'Grant ' + id, symbol: 'SYN',
    total_shares: 10, vested_shares: 6, unvested_shares: 4, grant_date: null, notes: null,
    created_at: '2026-01-01', updated_at: '2026-01-01',
  }
}

function rowAction(name: string, action: 'Edit' | 'Delete') {
  return within(screen.getByRole('row', { name: new RegExp(name) })).getByRole('button', { name: action })
}

it('reuses the other rows during typing and retries a rejected edit with the same draft and grant ID', async () => {
  const user = userEvent.setup()
  const first = grant('1')
  const nameRead = vi.fn(() => 'Grant 1')
  Object.defineProperty(first, 'grant_name', { get: nameRead })
  const last = grant('2')
  vi.mocked(getEquityGrants).mockResolvedValueOnce([first, last]).mockResolvedValueOnce([
    first, { ...last, company_name: 'Company B', total_shares: 16 }, grant('3'),
  ])
  let rejectSave!: (error: Error) => void
  vi.mocked(updateEquityGrant).mockReturnValueOnce(new Promise((_, reject) => { rejectSave = reject }))
    .mockResolvedValueOnce(last)

  render(<InvestmentsEquityShell />)
  await screen.findByText('Grant 2')
  fireEvent.click(rowAction('Grant 2', 'Edit'))
  const company = screen.getByLabelText('Company')
  expect(company).toHaveFocus()
  nameRead.mockClear()
  await user.type(company, ' B')
  expect(company).toHaveFocus()
  expect(nameRead).not.toHaveBeenCalled()

  const total = screen.getByLabelText('Total shares')
  fireEvent.change(total, { target: { value: '16' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
  expect(screen.getByRole('button', { name: 'Saving...' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
  await act(async () => rejectSave(new Error('Connection dropped')))
  expect(toast.error).toHaveBeenCalledWith('Connection dropped')
  expect(company).toHaveValue('Company B')
  expect(getEquityGrants).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
  expect(await screen.findByText('Grant 3')).toBeVisible()
  const payload = { company_name: 'Company B', grant_name: 'Grant 2', symbol: 'SYN', total_shares: 16,
    vested_shares: 6, unvested_shares: 4, grant_date: null, notes: null }
  expect(vi.mocked(updateEquityGrant).mock.calls).toEqual([['2', payload], ['2', payload]])
  expect(screen.getByText('36')).toBeVisible()
  fireEvent.click(rowAction('Grant 3', 'Edit'))
  expect(screen.getByLabelText('Grant name')).toHaveValue('Grant 3')
})

it('discards canceled drafts and refreshes the ledger after create and delete', async () => {
  const user = userEvent.setup()
  const first = grant('1')
  const added = { ...grant('2'), company_name: 'New Co', grant_name: 'New award' }
  vi.mocked(getEquityGrants).mockResolvedValueOnce([first]).mockResolvedValueOnce([first, added]).mockResolvedValueOnce([first])
  vi.mocked(createEquityGrant).mockResolvedValueOnce(added)
  vi.mocked(deleteEquityGrant).mockResolvedValueOnce({ success: true })
  render(<InvestmentsEquityShell />)
  await screen.findByText('Grant 1')
  fireEvent.click(rowAction('Grant 1', 'Edit'))
  fireEvent.change(screen.getByLabelText('Grant name'), { target: { value: 'discarded' } })
  await user.keyboard('{Escape}')
  fireEvent.click(rowAction('Grant 1', 'Edit'))
  expect(screen.getByLabelText('Grant name')).toHaveValue('Grant 1')
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(updateEquityGrant).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Add grant' }))
  expect(screen.getByLabelText('Grant name')).toHaveValue('')
  expect(screen.getByLabelText('Total shares')).toHaveValue(0)
  fireEvent.change(screen.getByLabelText('Company'), { target: { value: 'New Co' } })
  fireEvent.change(screen.getByLabelText('Grant name'), { target: { value: 'New award' } })
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Add grant' }))
  expect(await screen.findByText('New award')).toBeVisible()
  expect(createEquityGrant).toHaveBeenCalledExactlyOnceWith({
    company_name: 'New Co', grant_name: 'New award', symbol: null, total_shares: 0, vested_shares: 0,
    unvested_shares: 0, grant_date: null, notes: null,
  })
  fireEvent.click(rowAction('New award', 'Delete'))
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(deleteEquityGrant).not.toHaveBeenCalled()
  fireEvent.click(rowAction('New award', 'Delete'))
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }))
  await waitFor(() => expect(getEquityGrants).toHaveBeenCalledTimes(3))
  await screen.findByRole('table')
  expect(screen.getByText('Grant 1')).toBeVisible()
  expect(screen.queryByText('New award')).toBeNull()
  expect(deleteEquityGrant).toHaveBeenCalledExactlyOnceWith('2')
})

it('shows loading and a read failure, then accepts late data when the page is reopened', async () => {
  vi.mocked(getEquityGrants).mockRejectedValueOnce(new Error('Grants unavailable'))
  const page = render(<InvestmentsEquityShell />)
  expect(screen.queryByRole('table')).toBeNull()
  expect(await screen.findByText('Grants unavailable')).toBeVisible()
  page.unmount()
  let returnRows!: (rows: EquityGrant[]) => void
  vi.mocked(getEquityGrants).mockReturnValueOnce(new Promise(resolve => { returnRows = resolve }))
  render(<InvestmentsEquityShell />)
  expect(screen.queryByRole('table')).toBeNull()
  await act(async () => returnRows([grant('42')]))
  expect(rowAction('Grant 42', 'Edit')).toBeEnabled()
  expect(rowAction('Grant 42', 'Delete')).toBeEnabled()
  expect(screen.getByText('Total shares').nextElementSibling).toHaveTextContent('10')
})
