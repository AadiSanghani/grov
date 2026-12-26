import { Suspense } from "react"
import { DashboardReadError } from "./read-error"
import { format, startOfYear, subMonths } from "date-fns"

import { NET_WORTH_OPTIONS, readRangeKey, type NetWorthRangeKey } from "./range-options"
import { NetWorthCard } from "@/components/dashboard/net-worth-card"
import { getNetWorthHistory } from "@/lib/balances"

type ResolvedSearchParams = Record<string, string | string[] | undefined>

export type { NetWorthRangeKey } from "./range-options"

export interface NetWorthPoint {
  label: string
  netWorth: number
}

export interface NetWorthSeriesResult {
  points: NetWorthPoint[]
}

function getDateRange(
  rangeKey: NetWorthRangeKey,
): { startDate: string; endDate: string; granularity: "daily" | "monthly" } {
  const today = new Date()
  const tomorrow = new Date(today)
  tomorrow.setDate(tomorrow.getDate() + 1)
  const endDate = format(tomorrow, "yyyy-MM-dd")

  switch (rangeKey) {
    case "one_month":
      return {
        startDate: format(subMonths(today, 1), "yyyy-MM-dd"),
        endDate,
        granularity: "daily",
      }
    case "three_months":
      return {
        startDate: format(subMonths(today, 3), "yyyy-MM-dd"),
        endDate,
        granularity: "daily",
      }
    case "six_months":
      return {
        startDate: format(subMonths(today, 6), "yyyy-MM-dd"),
        endDate,
        granularity: "monthly",
      }
    case "ytd":
      return {
        startDate: format(startOfYear(today), "yyyy-MM-dd"),
        endDate,
        granularity: "monthly",
      }
    case "all_time":
      return { startDate: "2020-01-01", endDate, granularity: "monthly" }
  }
}

async function NetWorthSectionInner({
  searchParams,
}: DashboardNetWorthSectionProps) {
  const rangeKey = readRangeKey(searchParams?.netWorthRange, NET_WORTH_OPTIONS)
  const { startDate, endDate, granularity } = getDateRange(rangeKey)

  const rows = await getNetWorthHistory(startDate, endDate, granularity).catch((error) => {
    console.error("Failed to load net worth data for dashboard:", error)
    return null
  })
  if (!rows) return <DashboardReadError title="Net worth" />

  const points: NetWorthPoint[] = rows.map((row) => {
    const dateString = row.date.length === 7 ? `${row.date}-01` : row.date
    return {
      label: granularity === "monthly"
        ? format(new Date(dateString), "MMM yyyy")
        : format(new Date(dateString), "MMM d"),
      netWorth: row.net_worth,
    }
  })
  return <NetWorthCard rangeKey={rangeKey} data={{ points }} />
}

interface DashboardNetWorthSectionProps {
  searchParams?: ResolvedSearchParams
}

export function DashboardNetWorthSection(
  props: DashboardNetWorthSectionProps,
) {
  return (
    <Suspense
      fallback={
        <NetWorthCard
          rangeKey="one_month"
          loading
          data={{ points: [] }}
        />
      }
    >
      <NetWorthSectionInner {...props} />
    </Suspense>
  )
}
