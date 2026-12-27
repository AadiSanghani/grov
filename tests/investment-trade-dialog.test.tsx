import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { InvestmentsTradeDialog } from '@/components/investments/trade-dialog'
import { createInvestmentTransaction, updateInvestmentTransaction } from '@/lib/investments/transactions'
import type { InvestmentTransaction } from '@/lib/investments/types'

vi.mock('@/lib/investments/transactions', () => ({
  createInvestmentTransaction: vi.fn(),
  updateInvestmentTransaction: vi.fn(),
}))

const accounts = [
  { id: 'margin', account_name: 'Margin', account_subtype: 'Brokerage' },
  { id: 'rrsp', account_name: 'RRSP', account_subtype: 'Retirement' },
]

it('uses refreshed account options and keeps the latest draft when choosing an account by keyboard', async () => {
  const user = userEvent.setup()
  const props = { open: true, accounts, onOpenChange: vi.fn(), onSaved: vi.fn() }
  const { rerender } = render(<InvestmentsTradeDialog {...props} />)
  const account = screen.getByRole('combobox', { name: 'Account' })
  expect(account).toHaveTextContent('Margin')

  rerender(<InvestmentsTradeDialog {...props} accounts={[
    { ...accounts[0], account_name: 'Joint margin' },
    { ...accounts[1], id: 'tfsa', account_name: 'TFSA' },
  ]} />)
  expect(account).toHaveTextContent('Joint margin')

  for (const [label, value] of [
    ['Ticker', 'abc'], ['Quantity', '3'], ['Unit price', '20'], ['Fees', '1.25'], ['Notes', 'latest draft'],
  ]) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } })
  }
  account.focus()
  await user.keyboard('[Space]')
  expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual(['Joint margin', 'TFSA'])
  await user.keyboard('[End]')
  await waitFor(() => expect(screen.getByRole('option', { name: 'TFSA' })).toHaveFocus())
  await user.keyboard('[Enter]')
  expect(account).toHaveTextContent('TFSA')
  await user.click(screen.getByRole('button', { name: 'Add trade' }))
  expect(createInvestmentTransaction).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    account_type_id: 'tfsa', ticker: 'ABC', quantity: 3, unit_price: 20, fees: 1.25, notes: 'latest draft',
  }))
})

it('locks the same selected account in Edit and unlocks it on return to Add', async () => {
  const props = { open: true, accounts, onOpenChange: vi.fn(), onSaved: vi.fn() }
  const trade: InvestmentTransaction = {
    id: 'tx', user_id: 'owner', account_type_id: 'margin', security_id: 'security',
    transaction_type: 'BUY', trade_date: '2026-10-01', quantity: 3, unit_price: 20, fees: 2,
    trade_currency: 'CAD', fx_rate_to_cad: null, notes: 'saved', created_at: '', updated_at: '',
  }
  const { rerender } = render(<InvestmentsTradeDialog {...props} />)
  const account = screen.getByRole('combobox', { name: 'Account' })
  rerender(<InvestmentsTradeDialog {...props} transaction={trade} />)
  expect(account).toBeDisabled()
  expect(account).toHaveTextContent('Margin')
  expect(screen.getByLabelText('Ticker')).toBeDisabled()
  fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'revised' } })
  await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
  expect(updateInvestmentTransaction).toHaveBeenCalledExactlyOnceWith('tx', {
    transaction_type: 'BUY', trade_date: '2026-10-01', quantity: 3, unit_price: 20, fees: 2,
    trade_currency: 'CAD', fx_rate_to_cad: null, notes: 'revised',
  })
  rerender(<InvestmentsTradeDialog {...props} />)
  expect(account).toBeEnabled()
  expect(screen.getByLabelText('Ticker')).toBeEnabled()
})
