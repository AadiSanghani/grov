import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { AddTransactionDialog } from "@/components/add-transaction-dialog"
import { EditTransactionDialog } from "@/components/edit-transaction-dialog"
import type { Account } from "@/lib/accounts"
import type { Transaction } from "@/lib/types"

const actions = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  deductions: vi.fn(),
  addMerchant: vi.fn(),
}))
vi.mock("@/lib/transactions", () => ({
  createTransaction: actions.create,
  updateTransaction: actions.update,
}))
vi.mock("@/lib/deductions", () => ({
  getDeductionsByTransactionId: actions.deductions,
}))
let merchants: { name: string }[]
vi.mock("@/app/data-context", () => ({
  useDataContext: () => ({
    merchants,
    addMerchant: actions.addMerchant,
  }),
}))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
const accounts: Account[] = [1, 2].map((id) => ({
  id,
  account_name: id === 1 ? "Checking" : "Savings",
  account_type: "Bank",
  account_balance: "100",
  account_subtype: "Checking",
  category: "asset",
}))
const categories = [
  { id: 1, name: "Dining Out", emoji: "🍽️", group_name: "Food" },
]
const transaction: Transaction = {
  id: "10",
  transaction_type: "outgoing",
  amount: 100,
  spending_amount: 40,
  merchant: "Coffee",
  category: "dining-out",
  account_type_id: "1",
  date: new Date(2026, 9, 31),
  notes: "shared lunch",
  affects_balance: true,
  trip_id: "trip-1",
  source_type: "trip_shared_expense",
}
const props = { accounts, categories, open: true, onOpenChange: vi.fn() }
beforeEach(() => {
  merchants = [{ name: "Coffee" }, { name: "Costco" }]
  actions.create.mockReset()
  actions.update.mockReset()
  actions.deductions.mockReset().mockResolvedValue([])
  actions.addMerchant.mockResolvedValue({ name: "new" })
})
function deferred() {
  let resolve!: (value: unknown) => void
  let reject!: (reason: Error) => void
  const promise = new Promise((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

describe("transaction editor", () => {
  it.each(["add", "edit"])("shows category emojis in the %s picker and selected category", async (editor) => {
    const user = userEvent.setup()
    render(editor === "add"
      ? <AddTransactionDialog {...props} />
      : <EditTransactionDialog {...props} transaction={transaction} onTransactionUpdated={vi.fn()} />)

    const category = screen.getByRole("combobox", { name: "Category" })
    if (editor === "edit") expect(category).toHaveTextContent("🍽️")
    await user.click(category)
    const option = screen.getByRole("option", { name: "Dining Out" })
    expect(option).toHaveTextContent("🍽️")
    await user.click(option)
    expect(category).toHaveTextContent("🍽️")
    expect(category).toHaveTextContent("Dining Out")
    expect(category.querySelector('[aria-hidden="true"]')).toHaveTextContent("🍽️")
  })

  it("keeps edits local until success, rejects repeated shortcuts, and retains the draft after failure", async () => {
    const pending = deferred()
    actions.update
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ account_type_id: 2, source_type: "server-confirmed" })
    const updated = vi.fn()
    render(
      <EditTransactionDialog
        {...props}
        transaction={transaction}
        onTransactionUpdated={updated}
      />
    )
    fireEvent.change(screen.getByLabelText("Notes"), {
      target: { value: "new draft" },
    })
    const date = screen.getByLabelText("Date")
    fireEvent.change(date, { target: { value: "25/12/2026" } })
    fireEvent.keyDown(date, { key: "Enter", ctrlKey: true })
    fireEvent.keyDown(date, { key: "Enter", ctrlKey: true })
    fireEvent.keyDown(date, { key: "Enter", ctrlKey: true, repeat: true })
    expect(actions.update).toHaveBeenCalledTimes(1)
    expect(updated).not.toHaveBeenCalled()
    expect(actions.update).toHaveBeenCalledWith(
      "10",
      expect.objectContaining({
        date: "2026-12-25",
        spending_amount: 40,
        notes: "new draft",
        trip_id: "trip-1",
        affects_balance: true,
      })
    )
    await act(async () => pending.reject(new Error("offline")))
    expect(screen.getByRole("alert")).toHaveTextContent("Your draft is intact")
    expect(screen.getByLabelText("Notes")).toHaveValue("new draft")
    expect(updated).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }))
    await waitFor(() =>
      expect(updated).toHaveBeenCalledWith(
        "10",
        expect.objectContaining({
          notes: "new draft",
          account_type_id: "2",
          source_type: "server-confirmed",
          spending_amount: 40,
          to_account_type_id: null,
        })
      )
    )
  })

  it("preserves typed combobox prefixes, arrows/Enter, nested Escape, and focus restoration", async () => {
    const user = userEvent.setup()
    render(<AddTransactionDialog {...props} />)
    const merchant = screen.getByRole("combobox", { name: "Merchant" })
    merchant.focus()
    await user.keyboard("Co")
    const input = screen.getByPlaceholderText("Search merchants…")
    expect(input).toHaveValue("Co")
    expect(input).toHaveFocus()
    await user.keyboard("{ArrowDown}{Enter}")
    expect(merchant).toHaveFocus()
    const account = screen.getByRole("combobox", { name: "Account" })
    account.focus()
    await user.keyboard("Ch")
    expect(screen.getByPlaceholderText("Search accounts…")).toHaveValue("Ch")
    await user.keyboard("{Enter}")
    expect(account).toHaveTextContent("Checking")
    expect(account).toHaveFocus()
    await user.tab()
    const category = screen.getByRole("combobox", { name: "Category" })
    expect(category).toHaveFocus()
    await user.keyboard("Di")
    expect(screen.getByPlaceholderText("Search categories…")).toHaveValue("Di")
    await user.keyboard("{Escape}")
    expect(category).toHaveFocus()
    expect(
      screen.getByRole("dialog", { name: "Add transaction" })
    ).toBeVisible()
    await user.click(screen.getByRole("button", { name: "TRANSFER" }))
    const to = screen.getByRole("combobox", { name: "To account" })
    to.focus()
    await user.keyboard("Sa")
    expect(screen.getByPlaceholderText("Search accounts…")).toHaveValue("Sa")
    await user.keyboard("{Enter}")
    expect(to).toHaveTextContent("Savings")
  })

  it.each(["add", "edit"])("browses and searches the full merchant list in %s", async editor => {
    const user = userEvent.setup()
    merchants = Array.from({ length: 2000 }, (_, i) => ({ name: `Merchant ${i + 1}` }))
    render(editor === "add"
      ? <AddTransactionDialog {...props} />
      : <EditTransactionDialog {...props} transaction={transaction} onTransactionUpdated={vi.fn()} />)
    const trigger = screen.getByRole("combobox", { name: "Merchant" })
    await user.click(trigger)
    const input = screen.getByRole("combobox", { name: "Search merchants" })
    await user.clear(input)
    const list = screen.getByRole("listbox", { name: "Merchants" })
    expect(input).toHaveAttribute("aria-controls", list.id)
    expect(screen.getAllByRole("option").length).toBeLessThan(20)

    const first = screen.getByRole("option", { name: "Merchant 1" })
    fireEvent.touchStart(first, { changedTouches: [{ clientX: 10, clientY: 150 }] })
    expect(fireEvent.touchMove(first, { changedTouches: [{ clientX: 10, clientY: 50 }] })).toBe(true)
    fireEvent.scroll(list, { target: { scrollTop: 1500 * 32 } })
    expect(screen.getByRole("option", { name: "Merchant 1501" })).toBeInTheDocument()
    expect(document.getElementById(input.getAttribute("aria-activedescendant")!)).toHaveTextContent("Merchant 1")
    await user.keyboard("{End}{ArrowUp}")
    const late = screen.getByRole("option", { name: "Merchant 1999" })
    expect(late).toHaveAttribute("aria-posinset", "1999")
    expect(late).toHaveAttribute("aria-setsize", "2000")
    expect(late).toHaveAttribute("aria-selected", "true")
    expect(input).toHaveAttribute("aria-activedescendant", late.id)
    Object.defineProperty(list, "clientHeight", { value: 80 })
    await user.keyboard("{PageUp}")
    expect(screen.getByRole("option", { name: "Merchant 1997" })).toHaveAttribute("aria-selected", "true")
    await user.keyboard("{PageDown}")
    expect(input).toHaveAttribute("aria-activedescendant", late.id)
    expect(input).toHaveFocus()
    await user.keyboard("{Enter}")
    expect(trigger).toHaveTextContent("Merchant 1999")
    expect(trigger).toHaveFocus()
    expect(trigger).toHaveAttribute("aria-expanded", "false")

    await user.keyboard("2000")
    const match = screen.getByRole("option", { name: "Merchant 2000" })
    await user.click(match)
    expect(trigger).toHaveTextContent("Merchant 2000")
    expect(actions.addMerchant).not.toHaveBeenCalled()
  })

  it("accepts merchants loaded during a search and keeps a custom merchant through a failed save", async () => {
    const user = userEvent.setup()
    merchants = []
    const editor = () => <EditTransactionDialog {...props} transaction={transaction} onTransactionUpdated={vi.fn()} />
    const { rerender } = render(editor())
    const trigger = screen.getByRole("combobox", { name: "Merchant" })
    trigger.focus()
    await user.keyboard("Coffee")
    expect(screen.getByRole("option", { name: 'Add "Coffee"' })).toBeVisible()
    merchants = [{ name: "Coffee" }]
    rerender(editor())
    const input = screen.getByRole("combobox", { name: "Search merchants" })
    expect(input).toHaveFocus()
    expect(input).toHaveAttribute("aria-activedescendant", screen.getByRole("option", { name: "Coffee" }).id)
    expect(screen.queryByRole("option", { name: 'Add "Coffee"' })).toBeNull()
    await user.clear(input)
    await user.type(input, "New cafe{Enter}")
    expect(trigger).toHaveTextContent("New cafe")
    expect(actions.addMerchant).not.toHaveBeenCalled()

    const pending = deferred()
    actions.update.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({})
    await user.click(screen.getByRole("button", { name: "Save changes" }))
    expect(actions.addMerchant).toHaveBeenCalledWith("New cafe")
    expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled()
    await act(async () => pending.reject(new Error("offline")))
    expect(screen.getByRole("alert")).toHaveTextContent("Your draft is intact")
    expect(trigger).toHaveTextContent("New cafe")
    await user.click(screen.getByRole("button", { name: "Save changes" }))
    expect(actions.update).toHaveBeenLastCalledWith("10", expect.objectContaining({ merchant: "New cafe" }))
  })

  it("keeps the duplicate date default and rejects matching transfer accounts after From changes", async () => {
    const user = userEvent.setup()
    render(<AddTransactionDialog
      {...props}
      defaultDate={new Date(2026, 11, 25)}
      duplicateFrom={{ ...transaction, transaction_type: "transfer", to_account_type_id: "2" }}
    />)
    expect(screen.getByLabelText("Date")).toHaveValue("25/12/2026")
    expect(screen.getByLabelText("Amount")).toHaveValue("$100.00")
    expect(screen.getByRole("combobox", { name: "To account" })).toHaveTextContent("Savings")
    screen.getByRole("combobox", { name: "From account" }).focus()
    await user.keyboard("Sa{Enter}")
    await user.click(screen.getByRole("button", { name: "Add transaction" }))
    expect(screen.getByText("From and To accounts must be different.")).toBeVisible()
    expect(actions.create).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "" } })
    await user.click(screen.getByRole("button", { name: "Add transaction" }))
    expect(screen.getByLabelText("Amount")).toHaveFocus()
    expect(screen.getByText("Please enter a valid amount.")).toBeVisible()
  })

  it("creates once with the entered date and share, then clears financial details for add another", async () => {
    const user = userEvent.setup()
    const pending = deferred()
    actions.create.mockReturnValue(pending.promise)
    const refresh = vi.fn()
    render(<AddTransactionDialog {...props} onAfterSave={refresh} />)
    fireEvent.change(screen.getByLabelText("Amount"), {
      target: { value: "100" },
    })
    fireEvent.change(screen.getByLabelText("My share"), {
      target: { value: "40" },
    })
    screen.getByRole("combobox", { name: "Account" }).focus()
    await user.keyboard("Ch{Enter}")
    fireEvent.change(screen.getByLabelText("Date"), {
      target: { value: "25/12/2026" },
    })
    fireEvent.click(
      screen.getByRole("button", { name: "Save and add another" })
    )
    expect(actions.create).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 100,
        spending_amount: 40,
        date: "2026-12-25",
        account_type_id: "1",
      })
    )
    fireEvent.keyDown(screen.getByLabelText("Date"), {
      key: "Enter",
      ctrlKey: true,
    })
    expect(actions.create).toHaveBeenCalledTimes(1)
    expect(refresh).not.toHaveBeenCalled()
    await act(async () => pending.resolve({ id: "created-1" }))
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(screen.getByLabelText("Amount")).toHaveValue("$")
    expect(screen.getByLabelText("My share")).toHaveValue("$")
    expect(screen.getByLabelText("Date")).toHaveValue("25/12/2026")
    expect(screen.getByRole("combobox", { name: "Account" })).toHaveTextContent(
      "Checking"
    )
    await waitFor(() => expect(screen.getByLabelText("Amount")).toHaveFocus())
  })

  it("submits payroll rows on add and an explicit empty array when the last row is removed", async () => {
    const user = userEvent.setup()
    const paycheck = { ...transaction, transaction_type: "incoming" as const, category: "paychecks" }
    actions.update.mockResolvedValue({})
    const add = render(<AddTransactionDialog {...props} duplicateFrom={paycheck} />)
    await user.click(screen.getByRole("button", { name: /Payroll Deductions/i }))
    await user.click(screen.getByText("Select deduction").closest("button")!)
    await user.click(screen.getByRole("option", { name: "CPP" }))
    fireEvent.change(screen.getByDisplayValue("$"), { target: { value: "12.00" } })
    await user.click(screen.getByRole("button", { name: "Add transaction" }))
    expect(actions.create).toHaveBeenCalledWith(expect.objectContaining({
      transaction_type: "incoming", deductions: [{ label: "CPP", amount: 12, target_account_id: null }],
    }))
    add.unmount()

    actions.deductions.mockResolvedValue([{ label: "CPP", amount: 12 }])
    render(<EditTransactionDialog {...props} transaction={paycheck} onTransactionUpdated={vi.fn()} />)
    await user.click(await screen.findByRole("button", { name: "Remove deduction" }))
    await user.click(screen.getByRole("button", { name: "Save changes" }))
    expect(actions.update).toHaveBeenCalledWith("10", expect.objectContaining({
      transaction_type: "incoming", deductions: [],
    }))
  })

  it("blocks saves when payroll deductions fail to load, and preserves reimbursement subtype", async () => {
    const user = userEvent.setup()
    actions.deductions
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce([{ label: "RRSP", amount: 25, target_account_id: 3 }])
    actions.update.mockResolvedValue({})
    render(
      <EditTransactionDialog
        {...props}
        accounts={[...accounts, { ...accounts[0], id: 3, account_type: "Investments", account_name: "Retirement" }]}
        transaction={{
          ...transaction,
          transaction_type: "incoming",
          incoming_subtype: "reimbursement",
          affects_balance: false,
          account_type_id: null,
        }}
        onTransactionUpdated={vi.fn()}
      />
    )
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("Retry before saving")
    )
    fireEvent.keyDown(screen.getByLabelText("Date"), {
      key: "Enter",
      ctrlKey: true,
    })
    expect(actions.update).not.toHaveBeenCalled()
    await user.click(screen.getByRole("button", { name: "Retry deductions" }))
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled()
    )
    expect(screen.getByRole("option", { name: "Retirement (Checking)", selected: true })).toBeInTheDocument()
    fireEvent.change(screen.getByDisplayValue("$25.00"), { target: { value: "30" } })
    expect(screen.getByText("$130.00")).toBeVisible()
    await user.click(screen.getByRole("button", { name: "Add deduction" }))
    await user.click(screen.getByRole("button", { name: "Save changes" }))
    expect(screen.getByText("Enter a label for this deduction.")).toBeVisible()
    expect(actions.update).not.toHaveBeenCalled()
    await user.click(screen.getAllByRole("button", { name: "Remove deduction" })[1])
    await user.click(screen.getByRole("button", { name: "Save changes" }))
    expect(actions.update).toHaveBeenCalledWith(
      "10",
      expect.objectContaining({
        incoming_subtype: "reimbursement",
        account_type_id: null,
        affects_balance: false,
        spending_amount: null,
        deductions: [{ label: "RRSP", amount: 30, target_account_id: 3 }],
      })
    )
  })
})
