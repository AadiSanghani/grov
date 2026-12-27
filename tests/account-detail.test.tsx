import { render, screen, waitFor } from "@testing-library/react"
import { beforeEach, expect, it, vi } from "vitest"
import AccountDetailPage from "@/app/accounts/[id]/page"

const actions = vi.hoisted(() => ({
  list: vi.fn(), detail: vi.fn(), recent: vi.fn(), growth: vi.fn(),
}))
vi.mock("@/lib/accounts", () => ({ getAccounts: actions.list, getAccountById: actions.detail }))
vi.mock("@/lib/transactions", () => ({ getRecentTransactionsForAccount: actions.recent }))
vi.mock("@/lib/balances", () => ({ getAccountGrowthHistory: actions.growth }))
let routeId = "7"
vi.mock("next/navigation", () => ({ useParams: () => ({ id: routeId }) }))

const target = { id: 7, account_name: "Checking", account_type: "Cash", account_subtype: "", account_balance: "25" }
const savings = { ...target, id: 9, account_name: "Savings" }
const transfer = { id: "t1", transaction_type: "transfer", account_type_id: "7", to_account_type_id: "9", amount: 5, date: new Date() }

beforeEach(() => {
  routeId = "7"
  actions.list.mockResolvedValue([savings, target])
  actions.detail.mockResolvedValue(target)
  actions.recent.mockResolvedValue([transfer])
  actions.growth.mockResolvedValue([])
})

it.each(["7", "007suffix"])("loads a listed account for route ID %s", async (id) => {
  routeId = id
  render(<AccountDetailPage />)
  expect(await screen.findByRole("heading", { name: "Checking" })).toBeVisible()
  expect(screen.getByText("Checking → Savings")).toBeVisible()
  expect(screen.getByText("$25.00")).toBeVisible()
  expect(actions.list).toHaveBeenCalledExactlyOnceWith()
  expect(actions.recent).toHaveBeenCalledExactlyOnceWith(id, 10)
  expect(actions.detail).not.toHaveBeenCalled()
})

it.each([
  { reason: "beyond the row cap", archived_at: null },
  { reason: "archived", archived_at: "2026-01-01" },
])("loads an account that is $reason while transactions are pending", async ({ archived_at }) => {
  const list = Promise.withResolvers<(typeof target)[]>()
  const recent = Promise.withResolvers<(typeof transfer)[]>()
  actions.list.mockReturnValue(list.promise)
  actions.recent.mockReturnValue(recent.promise)
  actions.detail.mockResolvedValue({ ...target, archived_at })

  render(<AccountDetailPage />)
  expect(actions.list).toHaveBeenCalledExactlyOnceWith()
  expect(actions.recent).toHaveBeenCalledExactlyOnceWith("7", 10)
  expect(actions.detail).not.toHaveBeenCalled()
  list.resolve([savings])
  await waitFor(() => expect(actions.detail).toHaveBeenCalledExactlyOnceWith("7"))
  recent.resolve([transfer])
  expect(await screen.findByRole("heading", { name: "Checking" })).toBeVisible()
  expect(screen.getByText("Unassigned → Savings")).toBeVisible()
})

it.each(["missing target", "failed list"])("shows the account error for a %s", async (failure) => {
  const error = new Error(failure)
  if (failure === "missing target") {
    actions.list.mockResolvedValue([savings])
    actions.detail.mockRejectedValue(error)
  } else {
    actions.list.mockRejectedValue(error)
  }

  render(<AccountDetailPage />)
  expect(await screen.findByText("Account not found or unavailable.")).toBeVisible()
  expect(screen.getByRole("link", { name: "Back to Accounts" })).toHaveAttribute("href", "/accounts")
  expect(actions.detail).toHaveBeenCalledTimes(failure === "missing target" ? 1 : 0)
})
