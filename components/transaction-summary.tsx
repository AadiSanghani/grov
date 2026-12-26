"use client"

import * as React from "react"
import { cn } from "@/lib/utils"
import type { LedgerSummary } from "@/lib/ledger/pagination"

const currencyFormatter = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

function formatCurrency(amount: number) {
  return currencyFormatter.format(Math.abs(amount))
}

export const TransactionSummary = React.memo(function TransactionSummary({ metrics }: { metrics: LedgerSummary }) {
  const netClassName =
    metrics.net > 0
      ? "text-primary"
      : metrics.net < 0
        ? "text-destructive"
        : "text-foreground"

  return <div aria-label="Filtered transaction summary" className="grid grid-cols-3 divide-x rounded-xl border bg-muted/20">
    {[
      { label: "Spending", value: `-${formatCurrency(metrics.totalSpending)}` },
      { label: "Income", value: `+${formatCurrency(metrics.totalIncome)}` },
      { label: "Net", value: `${metrics.net >= 0 ? "+" : "-"}${formatCurrency(metrics.net)}` },
    ].map(metric => <div key={metric.label} className="min-w-0 px-3 py-3 sm:px-5">
      <p className="text-xs text-muted-foreground">{metric.label}</p>
      <p className={cn("mt-1 break-words text-sm font-semibold tabular-nums sm:text-xl", metric.label === "Net" && netClassName)}>{metric.value}</p>
    </div>)}
  </div>
})
