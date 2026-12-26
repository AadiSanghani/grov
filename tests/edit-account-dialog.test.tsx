import { createClient } from '@supabase/supabase-js'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { EditAccountDialog } from '@/components/edit-account-dialog'
import { getAccounts, updateAccount } from '@/lib/accounts'
import { createServerSupabaseClient } from '@/ssr/client'

vi.mock('@clerk/nextjs/server', () => ({ auth: async () => ({ userId: 'owner' }) }))
vi.mock('@/ssr/client', () => ({ createServerSupabaseClient: vi.fn() }))
vi.mock('@/lib/accounts', { spy: true })

function openEditor(balance: number, type = 'Cash', subtype = 'Checking') {
  const row = { id: 7, account_name: 'Everyday', account_type: type, account_subtype: subtype, account_balance: String(balance) }
  const requests: string[] = []
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    const table = new URL(String(url)).pathname.split('/').pop()
    requests.push(`${init?.method} ${table}`)
    if (init?.method === 'PATCH') {
      Object.assign(row, JSON.parse(String(init.body)))
      return Response.json(row)
    }
    if (init?.method === 'POST') return new Response(null, { status: 201 })
    return Response.json([row])
  })
  vi.mocked(createServerSupabaseClient).mockReturnValue(createClient('https://example.test', 'test-key', {
    global: { fetch }, auth: { persistSession: false, autoRefreshToken: false },
  }))
  const setAccounts = vi.fn()
  const onOpenChange = vi.fn()
  const account = { id: '7', name: row.account_name, type, subtype, balance, icon: null, lastUpdated: '' }
  render(<EditAccountDialog open account={account} onOpenChange={onOpenChange} setAccounts={setAccounts} />)
  return { row, requests, fetch, setAccounts, onOpenChange }
}

const editAmount = (value: string) => fireEvent.change(screen.getByPlaceholderText('$0.00'), { target: { value } })
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save' }))

it.each([
  { initial: 1234.567, edits: [] },
  { initial: 1234.5, edits: ['10', '$1,234.50'] },
])('keeps a concurrent posting when renaming an account opened at $initial', async ({ initial, edits }) => {
  const { row, requests, setAccounts, onOpenChange } = openEditor(initial)
  row.account_balance = '1400'
  edits.forEach(editAmount)
  fireEvent.change(screen.getByPlaceholderText('Account name'), { target: { value: 'Savings' } })
  save()
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  expect(requests).toEqual(['PATCH account_types', 'GET account_types'])
  expect(updateAccount).toHaveBeenCalledExactlyOnceWith('7', { name: 'Savings', type: 'Cash', subtype: 'Checking' })
  expect(getAccounts).toHaveBeenCalledTimes(1)
  expect(setAccounts).toHaveBeenCalledWith([expect.objectContaining({ name: 'Savings', balance: 1400 })])
})

it.each([
  { initial: 25, edits: ['0'], amount: 0, type: 'Cash' },
  { initial: 1234.567, edits: ['10', '$1,234.57'], amount: 1234.57, type: 'Cash' },
  { initial: -25, edits: ['-25.00'], amount: 25, type: 'Credit Card' },
])('writes an explicit balance of $amount and its daily snapshot', async ({ initial, edits, amount, type }) => {
  const { requests, fetch, row, onOpenChange } = openEditor(initial, type, type === 'Cash' ? 'Checking' : 'Credit Card')
  edits.forEach(editAmount)
  save()
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  expect(requests).toEqual(['PATCH account_types', 'POST account_daily_balances', 'GET account_types'])
  expect(row.account_balance).toBe(String(amount))
  expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toMatchObject({ account_id: 7, balance_amount: amount })
})

it('updates the category and subtype while preserving the current signed balance', async () => {
  const { row, requests, onOpenChange } = openEditor(-25)
  row.account_balance = '-35'
  const user = userEvent.setup()
  await user.click(screen.getAllByRole('combobox')[0])
  await user.click(screen.getByRole('option', { name: 'Credit Card' }))
  save()
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  expect(row).toMatchObject({ account_type: 'Credit Card', account_subtype: 'Credit Card', category: 'liability', account_balance: '-35' })
  expect(requests).toEqual(['PATCH account_types', 'GET account_types'])
})

it('keeps validation and write failures in the editor', async () => {
  const { fetch, requests, onOpenChange } = openEditor(50)
  editAmount('')
  save()
  expect(screen.getByText('Balance is required')).toBeVisible()
  expect(requests).toEqual([])

  editAmount('50')
  fetch.mockResolvedValueOnce(Response.json({ message: 'Update failed' }, { status: 400 }))
  save()
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled())
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(getAccounts).not.toHaveBeenCalled()
  expect(onOpenChange).not.toHaveBeenCalled()
})

it('allows an explicit negative correction through the server action', async () => {
  const { row, fetch, requests } = openEditor(10)
  await updateAccount('7', { balance: -12.34 })
  expect(requests).toEqual(['PATCH account_types', 'POST account_daily_balances'])
  expect(row.account_balance).toBe('-12.34')
  expect(JSON.parse(String(fetch.mock.calls[1][1]?.body)).balance_amount).toBe(-12.34)
})
