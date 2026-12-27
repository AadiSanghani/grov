import { Suspense } from "react"
import { DashboardReadError } from "./read-error"

import { RecentTransactionsCard } from "./recent-transactions-card"
import { getRecentTransactions } from "@/lib/transactions"
import { getCategories } from "@/lib/categories"

async function RecentTransactionsSectionInner() {
  const result = await Promise.all([
    getRecentTransactions(),
    getCategories(),
  ]).catch((error) => {
    console.error("Failed to load recent transactions for dashboard:", error)
    return null
  })
  if (!result) return <DashboardReadError title="Recent transactions" />
  const [transactions, categories] = result
  return (
    <RecentTransactionsCard
      transactions={transactions}
      categories={categories ?? []}
    />
  )
}

export function DashboardRecentTransactionsSection() {
  return (
    <Suspense
      fallback={
        <RecentTransactionsCard
          transactions={[]}
          categories={[]}
          loading
        />
      }
    >
      <RecentTransactionsSectionInner />
    </Suspense>
  )
}
