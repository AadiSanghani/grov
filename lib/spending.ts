'use server'

import { startOfMonth, endOfMonth, subMonths, format, parseISO, isValid, eachDayOfInterval } from "date-fns"

import { getCategories } from "@/lib/categories"
import { auth } from "@clerk/nextjs/server"
import { createServerSupabaseClient } from "@/ssr/client"
import { categoryNameToValue, toLocalDateString } from "@/lib/utils"

export type SpendingRangeKey =
  | "this_month_vs_last_month"
  | "this_month_vs_last_year"
  | "this_month_vs_last_3_months"

export interface SpendingPoint {
  label: string
  date: string
  amount: number
}

export interface SpendingCategoryChange {
  category: string
  label: string
  current: number
  comparison: number
  difference: number
}

export interface SpendingSeriesResult {
  categoryChanges: SpendingCategoryChange[]
  current: {
    label: string
    total: number
    points: SpendingPoint[]
  }
  comparison?: {
    label: string
    total: number
    points: SpendingPoint[]
  }
}

interface DateRange {
  start: string
  end: string
}

function getMonthDateRange(anchor: Date, throughDay: number): DateRange {
  const start = startOfMonth(anchor)
  const end = new Date(anchor.getFullYear(), anchor.getMonth(), throughDay)
  return {
    start: toLocalDateString(start),
    end: toLocalDateString(end),
  }
}

interface SpendingTotal {
  date: string
  category: string
  amount: number
}

async function readSpendingTotals(ranges: DateRange[]): Promise<SpendingTotal[]> {
  const { userId } = await auth()
  if (!userId) throw new Error("User not authenticated")
  const { data, error } = await createServerSupabaseClient().rpc("get_dashboard_spending", {
    p_month_ends: ranges.map((range) => range.end),
  })
  if (error) throw error
  if (!Array.isArray(data)) throw new Error("Invalid dashboard spending response")
  return data
}

function getMonthlySpending(range: DateRange, categoryThroughDay: number, totals: SpendingTotal[]) {
  const byDate = new Map<string, number>()
  const categories = new Map<string, number>()

  for (const { date, category, amount } of totals) {
    if (date < range.start || date > range.end) continue
    byDate.set(date, (byDate.get(date) ?? 0) + amount)
    if (Number(date.slice(-2)) <= categoryThroughDay) {
      categories.set(category, (categories.get(category) ?? 0) + amount)
    }
  }

  let total = 0
  const points = eachDayOfInterval({ start: parseISO(range.start), end: parseISO(range.end) })
    .map((day) => {
      const date = toLocalDateString(day)
      total += byDate.get(date) ?? 0
      return { date, label: format(day, "MMM d"), amount: total }
    })

  return { total, points, categories }
}

export async function getSpendingSeries(
  rangeKey: SpendingRangeKey,
  localDate: string,
): Promise<SpendingSeriesResult> {
  const today = parseISO(localDate)
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(localDate) ||
    !isValid(today) ||
    format(today, "yyyy-MM-dd") !== localDate
  ) {
    throw new Error("Invalid local date")
  }
  if (![
    "this_month_vs_last_month",
    "this_month_vs_last_year",
    "this_month_vs_last_3_months",
  ].includes(rangeKey)) {
    return getSpendingSeries("this_month_vs_last_month", localDate)
  }

  const comparisonMonths = rangeKey === "this_month_vs_last_year"
    ? [subMonths(today, 12)]
    : rangeKey === "this_month_vs_last_3_months"
      ? [1, 2, 3].map((months) => subMonths(today, months))
      : [subMonths(today, 1)]
  const throughDay = Math.min(today.getDate(), ...comparisonMonths.map((month) => endOfMonth(month).getDate()))
  const ranges = [
    getMonthDateRange(today, today.getDate()),
    ...comparisonMonths.map((month) => getMonthDateRange(month, throughDay)),
  ]
  const [totals, categories] = await Promise.all([readSpendingTotals(ranges), getCategories()])
  const [current, ...previousMonths] = ranges.map((range) => getMonthlySpending(range, throughDay, totals))

  const comparisonPoints = previousMonths[0].points.map((point, index) => ({
    ...point,
    amount: previousMonths.reduce((sum, month) => sum + month.points[index].amount, 0) / previousMonths.length,
  }))
  const comparisonCategories = new Map<string, number>()
  for (const month of previousMonths) {
    for (const [category, amount] of month.categories) {
      comparisonCategories.set(category, (comparisonCategories.get(category) ?? 0) + amount / previousMonths.length)
    }
  }
  const labels = new Map(categories.map((category) => [categoryNameToValue(category.name), category.name]))
  const categoryChanges = [...new Set([...current.categories.keys(), ...comparisonCategories.keys()])]
    .map((category) => {
      const currentAmount = current.categories.get(category) ?? 0
      const comparisonAmount = comparisonCategories.get(category) ?? 0
      return {
        category,
        label: labels.get(category) ?? (category === "uncategorized" ? "Uncategorized" : category),
        current: currentAmount,
        comparison: comparisonAmount,
        difference: Math.round((currentAmount - comparisonAmount) * 100) / 100,
      }
    })
    .filter((category) => category.difference !== 0)
    .sort((left, right) => Math.abs(right.difference) - Math.abs(left.difference) || left.label.localeCompare(right.label))
    .slice(0, 5)

  return {
    current: { label: format(today, "MMMM yyyy"), total: current.total, points: current.points },
    comparison: {
      label: previousMonths.length === 1 ? format(comparisonMonths[0], "MMMM yyyy") : "3-month average",
      total: comparisonPoints.at(-1)?.amount ?? 0,
      points: comparisonPoints,
    },
    categoryChanges,
  }
}
