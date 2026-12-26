import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { cloneElement, type ReactElement } from "react"
import { beforeEach, expect, it, vi } from "vitest"
import { CategoryReport } from "@/components/reports/category-report"
import type { Transaction } from "@/lib/types"

const actions = vi.hoisted(() => ({ transactions: vi.fn(), categories: vi.fn(), accounts: vi.fn() }))
vi.mock("@/lib/transactions", () => ({ getTransactionsInRange: actions.transactions }))
vi.mock("@/lib/categories", () => ({ getCategories: actions.categories }))
vi.mock("@/lib/accounts", () => ({ getAccounts: actions.accounts }))
const period = { startDate: "2026-10-01", endDate: "2026-10-31" }
vi.mock("@/app/reports/context", () => ({ useReportsContext: () => period }))
vi.mock("recharts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("recharts")>()
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: ReactElement<{ width?: number; height?: number }> }) =>
      cloneElement(children, { width: 480, height: 320 }),
  }
})

function transaction(overrides: Partial<Transaction>): Transaction {
  return {
    id: "1",
    merchant: "Example",
    category: "groceries",
    date: new Date("2026-10-20T12:00:00Z"),
    account_type_id: "cash",
    transaction_type: "outgoing",
    amount: 20,
    ...overrides,
  }
}

beforeEach(() => {
  period.endDate = "2026-10-31"
  window.history.replaceState(null, "", "/reports/spending")
  actions.categories.mockResolvedValue([
    { name: "Groceries", emoji: "", group_name: "Food" },
    { name: "Rent", emoji: "", group_name: "Housing" },
    { name: "Paychecks", emoji: "", group_name: "Income" },
    { name: "Dividends", emoji: "", group_name: "Income" },
  ])
  actions.accounts.mockResolvedValue([
    { id: "cash", account_name: "Checking", account_type: "Cash", category: "asset" },
    { id: "investments", account_name: "Portfolio", account_type: "Investments", category: "asset" },
  ])
})

it("opens an overview category link and clears the transaction filter", async () => {
  window.history.replaceState(null, "", "/reports/spending?category=groceries")
  actions.transactions.mockResolvedValue([
    transaction({ id: "1", merchant: "Market", spending_amount: 12 }),
    transaction({ id: "2", merchant: "Landlord", category: "rent", amount: 500 }),
  ])

  render(<CategoryReport kind="spending" />)
  const categoryPanel = await screen.findByRole("region", { name: "Spending by category" })
  const chart = within(categoryPanel).getByRole("group", { name: "Spending distribution pie chart" })
  expect(chart).toBeVisible()
  expect(within(chart).getByText("Rent")).toBeVisible()
  expect(within(chart).getByText("Groceries")).toBeVisible()
  expect(within(categoryPanel).getByRole("heading", { name: "Category breakdown" })).toBeVisible()
  const selected = await screen.findByRole("region", { name: "Groceries transactions" })
  expect(within(selected).getByText("Market")).toBeVisible()
  expect(within(selected).queryByText("Landlord")).not.toBeInTheDocument()
  const slices = document.querySelectorAll(".recharts-pie-sector path")
  expect(slices).toHaveLength(2)
  fireEvent.click(slices[0])
  expect(within(screen.getByRole("region", { name: "Rent transactions" })).getByText("Landlord")).toBeVisible()
  fireEvent.click(screen.getByRole("button", { name: "Clear filter" }))
  await waitFor(() => expect(screen.getByRole("region", { name: "Recent transactions" })).toBeVisible())
  expect(screen.getByText("Landlord")).toBeVisible()
  expect(window.location.search).toBe("")
})

it("keeps direct investment deposits out of the income breakdown", async () => {
  window.history.replaceState(null, "", "/reports/income")
  actions.transactions.mockResolvedValue([
    transaction({ id: "1", merchant: "Employer", category: "paychecks", transaction_type: "incoming", incoming_subtype: "income", amount: 1000 }),
    transaction({ id: "2", merchant: "Broker", category: "dividends", transaction_type: "incoming", incoming_subtype: "income", account_type_id: "investments", amount: 200 }),
  ])

  render(<CategoryReport kind="income" />)
  const categoryPanel = await screen.findByRole("region", { name: "Income by category" })
  const chart = within(categoryPanel).getByRole("group", { name: "Income distribution pie chart" })
  expect(chart).toBeVisible()
  expect(within(chart).getByText("Paychecks")).toBeVisible()
  expect(within(categoryPanel).getByRole("heading", { name: "Category breakdown" })).toBeVisible()
  await waitFor(() => expect(screen.getByText("Employer")).toBeVisible())
  expect(screen.queryByText("Broker")).not.toBeInTheDocument()
  expect(screen.getByText("Total income").nextElementSibling).toHaveTextContent("$1,000.00")
})

function purchases(count: number) {
  return Array.from({ length: count }, (_, index) => transaction({
    id: String(index), merchant: `Shop ${index}`, category: index % 2 ? "rent" : "groceries",
  }))
}

it("pages through every match in source order and resets on category and history changes", async () => {
  const user = userEvent.setup()
  const data = purchases(205)
  const groceryNames = data.filter((row) => row.category === "groceries").map((row) => row.merchant)
  actions.transactions.mockResolvedValue(data)
  render(<CategoryReport kind="spending" />)
  const recent = await screen.findByRole("region", { name: "Recent transactions" })
  expect(within(recent).getAllByText(/^Shop /)).toHaveLength(20)
  expect(within(recent).queryByRole("navigation")).toBeNull()

  await user.click(screen.getByRole("button", { name: /Groceries/ }))
  const names = () => screen.getAllByText(/^Shop /).map((node) => node.textContent)
  const next = screen.getByRole("button", { name: "Next page" })
  const previous = screen.getByRole("button", { name: "Previous page" })
  expect(previous).toBeDisabled()
  expect(names()).toEqual(groceryNames.slice(0, 50))
  next.focus()
  await user.keyboard("{Enter}")
  expect(names()).toEqual(groceryNames.slice(50, 100))
  expect(next).toHaveFocus()
  await user.keyboard("{Enter}")
  expect(names()).toEqual(groceryNames.slice(100))
  expect(next).toBeDisabled()
  expect(screen.getByRole("status")).toHaveTextContent("101–103 of 103 transactions")
  expect(screen.getByRole("status")).toHaveFocus()
  expect(screen.getByText("Total spending").nextElementSibling).toHaveTextContent("$4,100.00")
  await user.click(previous)
  expect(names()).toEqual(groceryNames.slice(50, 100))

  await user.click(screen.getByRole("button", { name: /Rent/ }))
  expect(names()[0]).toBe("Shop 1")
  await user.click(screen.getByRole("button", { name: "Next page" }))
  act(() => window.history.back())
  await waitFor(() => expect(names()).toEqual(groceryNames.slice(0, 50)))
  act(() => {
    window.history.replaceState(null, "", "?category=missing")
    window.dispatchEvent(new PopStateEvent("popstate"))
  })
  expect(screen.getByText("No matching transactions in this period.")).toBeVisible()
  expect(screen.queryByRole("navigation")).toBeNull()
})

it("keeps the loaded page during a slow or failed period change and resets after retry", async () => {
  window.history.replaceState(null, "", "?category=groceries")
  let rejectRefresh!: (error: Error) => void
  actions.transactions
    .mockResolvedValueOnce(purchases(205))
    .mockReturnValueOnce(new Promise((_, reject) => { rejectRefresh = reject }))
    .mockResolvedValueOnce(purchases(99))
  const { rerender } = render(<CategoryReport kind="spending" />)
  fireEvent.click(await screen.findByRole("button", { name: "Next page" }))
  fireEvent.click(screen.getByRole("button", { name: "Next page" }))
  period.endDate = "2026-10-25"
  rerender(<CategoryReport kind="spending" />)
  expect(screen.getByText("Updating report…")).toBeVisible()
  expect(screen.getByText("Shop 204")).toBeVisible()
  await act(async () => { rejectRefresh(new Error("Refresh failed")) })
  expect(screen.getByRole("alert")).toHaveTextContent("Unable to load this period")
  expect(screen.getByText("Shop 204")).toBeVisible()
  fireEvent.click(screen.getByRole("button", { name: "Retry" }))
  expect(await screen.findByText("Shop 0")).toBeVisible()
  expect(screen.getAllByText(/^Shop /)).toHaveLength(50)
  expect(screen.queryByRole("navigation")).toBeNull()
  expect(screen.queryByText("Shop 204")).toBeNull()
})
