import type { SpendingRangeKey } from "@/lib/spending"

export const NET_WORTH_OPTIONS = [
  { value: "one_month", label: "1 Month" },
  { value: "three_months", label: "3 Months" },
  { value: "six_months", label: "6 Months" },
  { value: "ytd", label: "YTD" },
  { value: "all_time", label: "All Time" },
] as const

export type NetWorthRangeKey = (typeof NET_WORTH_OPTIONS)[number]["value"]

export const SPENDING_RANGE_OPTIONS = [
  { value: "this_month_vs_last_month", label: "vs. last month" },
  { value: "this_month_vs_last_year", label: "vs. same month last year" },
  { value: "this_month_vs_last_3_months", label: "vs. 3-month average" },
] as const satisfies readonly { value: SpendingRangeKey; label: string }[]

export function readRangeKey<Key extends string>(
  raw: string | string[] | null | undefined,
  options: readonly [{ value: Key }, ...{ value: Key }[]],
): Key {
  const first = Array.isArray(raw) ? raw[0] : raw
  return options.find((option) => option.value === first)?.value ?? options[0].value
}
