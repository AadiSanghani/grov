import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import { AddAccountDialog } from "@/components/add-account-dialog"
import { EditAccountDialog } from "@/components/edit-account-dialog"
import { transformAccountsFromApi } from "@/lib/account-display"

const actions = vi.hoisted(() => ({ createAccount: vi.fn(), updateAccount: vi.fn() }))
vi.mock("@/lib/accounts", () => actions)
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

it.each(["add", "edit"])("%s preserves the editable balance and closes after the account refresh", async mode => {
  let finishRefresh!: () => void
  const refresh = vi.fn(() => new Promise<void>(resolve => { finishRefresh = resolve }))
  const close = vi.fn()
  const props = { open: true, onOpenChange: close, onAfterSave: refresh }
  if (mode === "add") {
    render(<AddAccountDialog {...props} />)
    fireEvent.click(screen.getByRole("button", { name: "Vehicles" }))
    fireEvent.change(screen.getByPlaceholderText("My Vehicles Account"), { target: { value: "Car" } })
  } else {
    const [account] = transformAccountsFromApi([{
      id: 7, account_type: "Vehicles", account_name: "Car", account_subtype: "Car",
      category: "liability", account_balance: "-1000.25",
    }])
    render(<EditAccountDialog {...props} account={account} />)
    expect(screen.getByPlaceholderText("$0.00")).toHaveValue("$-1,000.25")
  }

  const balance = screen.getByPlaceholderText("$0.00")
  fireEvent.change(balance, { target: { value: "" } })
  fireEvent.click(screen.getByRole("button", { name: "Save" }))
  expect(balance).toHaveValue("$")
  expect(screen.getByText("Balance is required")).toBeVisible()
  fireEvent.change(balance, { target: { value: "1234." } })
  expect(balance).toHaveValue("$1,234.")
  expect(balance).toHaveAttribute("aria-invalid", "false")

  fireEvent.click(screen.getByRole("button", { name: "Save" }))
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
  const data = { type: "Vehicles", name: "Car", subtype: "Car", balance: 1234 }
  if (mode === "add") expect(actions.createAccount).toHaveBeenCalledWith(data)
  else expect(actions.updateAccount).toHaveBeenCalledWith("7", data)
  expect(close).not.toHaveBeenCalled()
  await act(async () => finishRefresh())
  expect(close).toHaveBeenCalledWith(false)
})
