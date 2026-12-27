import { act, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import AccountDetailPage from "@/app/accounts/[id]/page"
import { getAccountById } from "@/lib/accounts"
import { getAccountGrowthHistory } from "@/lib/balances"
import type { AccountGrowthDataPoint } from "@/lib/types"

let accountId: string
vi.mock("next/navigation", () => ({ useParams: () => ({ id: accountId }) }))
vi.mock("@/lib/accounts", () => ({ getAccountById: vi.fn(), getAccounts: async () => [] }))
vi.mock("@/lib/transactions", () => ({ getRecentTransactionsForAccount: async () => [] }))
vi.mock("@/lib/balances", () => ({ getAccountGrowthHistory: vi.fn() }))

function rows(balance: number): AccountGrowthDataPoint[] {
  return [{ date: "2026-12-01", balance, growth_amount: 0, growth_pct: 0 }]
}

async function chooseRange(name: string) {
  const user = userEvent.setup()
  await user.click(screen.getByRole("combobox", { name: "Select timeline range" }))
  await user.click(screen.getByRole("option", { name }))
}

beforeEach(() => {
  accountId = "7"
  vi.mocked(getAccountById).mockImplementation(async id => ({ id, account_name: `Account ${id}` }))
  vi.mocked(getAccountGrowthHistory).mockResolvedValue([])
})

afterEach(() => vi.restoreAllMocks())

it("keeps the newest Month to Date request when returning from All Time", async () => {
  const first = Promise.withResolvers<AccountGrowthDataPoint[]>()
  const middle = Promise.withResolvers<AccountGrowthDataPoint[]>()
  const latest = Promise.withResolvers<AccountGrowthDataPoint[]>()
  vi.mocked(getAccountGrowthHistory)
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(middle.promise)
    .mockReturnValueOnce(latest.promise)
  render(<AccountDetailPage />)
  await screen.findByRole("combobox")
  await chooseRange("All Time")
  await chooseRange("Month to Date")

  await act(async () => first.resolve(rows(111)))
  expect(screen.getByText("Loading account growth...")).toBeVisible()
  await act(async () => latest.resolve(rows(333)))
  const error = vi.spyOn(console, "error").mockImplementation(() => {})
  await act(async () => middle.reject(new Error("late failure")))
  expect(screen.getByText("Start balance").nextElementSibling).toHaveTextContent("$333.00")
  expect(error).not.toHaveBeenCalled()
})

it("keeps account details and the selected range together across overlapping navigations", async () => {
  const oldRange = Promise.withResolvers<AccountGrowthDataPoint[]>()
  const oldAccount = Promise.withResolvers<{ account_name: string }>()
  const currentAccount = Promise.withResolvers<{ account_name: string }>()
  const page = render(<AccountDetailPage />)
  await screen.findByRole("combobox")
  vi.mocked(getAccountGrowthHistory).mockReturnValueOnce(oldRange.promise)
  await chooseRange("All Time")

  vi.mocked(getAccountById).mockReturnValueOnce(oldAccount.promise).mockReturnValueOnce(currentAccount.promise)
  accountId = "8"
  page.rerender(<AccountDetailPage />)
  accountId = "7"
  vi.mocked(getAccountGrowthHistory).mockResolvedValueOnce(rows(777))
  page.rerender(<AccountDetailPage />)
  await act(async () => oldAccount.resolve({ account_name: "Account 8" }))
  expect(screen.queryByRole("combobox")).toBeNull()
  await act(async () => currentAccount.resolve({ account_name: "Account 7" }))
  await act(async () => oldRange.resolve(rows(111)))
  expect(screen.getByRole("heading", { name: "Account 7" })).toBeVisible()
  expect(screen.getByRole("combobox")).toHaveTextContent("All Time")
  expect(screen.getByText("Start balance").nextElementSibling).toHaveTextContent("$777.00")
})

it("ignores both rejected reads after unmount", async () => {
  const account = Promise.withResolvers<never>()
  const history = Promise.withResolvers<never>()
  vi.mocked(getAccountById).mockReturnValueOnce(account.promise)
  vi.mocked(getAccountGrowthHistory).mockReturnValueOnce(history.promise)
  const error = vi.spyOn(console, "error").mockImplementation(() => {})
  const page = render(<AccountDetailPage />)
  page.unmount()
  await act(async () => {
    account.reject(new Error("account unavailable"))
    history.reject(new Error("history unavailable"))
  })
  expect(error).not.toHaveBeenCalled()
})

it("shows the empty state for a current failure and reads again when returning to that range", async () => {
  const failure = new Error("history unavailable")
  const error = vi.spyOn(console, "error").mockImplementation(() => {})
  vi.mocked(getAccountGrowthHistory).mockRejectedValueOnce(failure)
  render(<AccountDetailPage />)
  expect(await screen.findByText("No balance history in this range for this account.")).toBeVisible()
  expect(error).toHaveBeenCalledWith("Failed to load account growth:", failure)
  await chooseRange("Month to Date")
  expect(getAccountGrowthHistory).toHaveBeenCalledTimes(1)
  await chooseRange("All Time")
  vi.mocked(getAccountGrowthHistory).mockResolvedValueOnce(rows(222))
  await chooseRange("Month to Date")
  expect(getAccountGrowthHistory).toHaveBeenCalledTimes(3)
  expect(screen.getByText("Start balance").nextElementSibling).toHaveTextContent("$222.00")
})
