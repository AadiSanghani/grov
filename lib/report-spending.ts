"use server"

import { summarizeReport } from "@/lib/report-summary"
import { getTransactionsInRange } from "@/lib/transactions"

export async function getReportSpendingInRange(startDate: string, endDate: string) {
  const transactions = await getTransactionsInRange(startDate, endDate)
  // Account types only affect income. Spending uses the same rows, in query order.
  return summarizeReport(transactions ?? [], {}).spending
}
