import { expect, it, vi } from "vitest"
import { getReportSpendingInRange } from "@/lib/report-spending"
import { getTransactionsInRange } from "@/lib/transactions"
import type { Transaction } from "@/lib/types"

vi.mock("@/lib/transactions", () => ({ getTransactionsInRange: vi.fn() }))

it("returns just the personal spending from the range reader at its original precision", async () => {
  const expense: Transaction = {
    date: new Date(2026, 8, 13), merchant: "Shop", category: "food",
    transaction_type: "outgoing", account_type_id: null, amount: 0.10,
  }
  vi.mocked(getTransactionsInRange).mockResolvedValue([
    ...Array<Transaction>(80).fill(expense),
    { ...expense, amount: 500, spending_amount: 0 },
    { ...expense, amount: 500, transaction_type: "incoming" },
    { ...expense, amount: 500, transaction_type: "transfer" },
  ])

  const previous = await getReportSpendingInRange("2026-08-31", "2026-09-30")

  expect(getTransactionsInRange).toHaveBeenCalledExactlyOnceWith("2026-08-31", "2026-09-30")
  // Rounding this to $8 would move an $8.04 current period below the 0.5% threshold.
  expect(previous).toBe(7.999999999999988)
})

it("returns zero for an empty period and propagates range errors", async () => {
  const error = new Error("Range read failed")
  vi.mocked(getTransactionsInRange).mockResolvedValueOnce([]).mockRejectedValueOnce(error)
  await expect(getReportSpendingInRange("2026-09-01", "2026-09-30")).resolves.toBe(0)
  await expect(getReportSpendingInRange("2026-09-01", "2026-09-30")).rejects.toBe(error)
})
