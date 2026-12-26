import type { AllocationSlice, PortfolioSeriesPoint } from "@/lib/investments/types"

export const CAD_CURRENCY = "CAD"

export function round2(value: number): number {
  return Math.round(value * 100) / 100
}

export function toIsoDate(input: Date | string): string {
  if (input instanceof Date) {
    return input.toISOString().slice(0, 10)
  }
  return input.slice(0, 10)
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00.000Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

export function getDateInterval(startDate: string, endDate: string): string[] {
  const values: string[] = []
  let cursor = startDate
  while (cursor <= endDate) {
    values.push(cursor)
    cursor = addDays(cursor, 1)
  }
  return values
}

export function normalizeCurrency(value: string | null | undefined): string {
  return (value ?? CAD_CURRENCY).trim().toUpperCase()
}

export function normalizeTicker(value: string): string {
  return value.trim().toUpperCase()
}

export function isDateOnly(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value)
}

export function formatDateForEt(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date)
}

export function getEtHourMinute(date: Date): { hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(date)

  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "0")
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? "0")
  return { hour, minute }
}

export function toAllocationSlices(source: Map<string, number>): AllocationSlice[] {
  const total = Array.from(source.values()).reduce((sum, value) => sum + value, 0)
  if (total <= 0) return []

  return Array.from(source.entries())
    .map(([label, value]) => ({
      label,
      value_cad: round2(value),
      pct: round2((value / total) * 100),
    }))
    .sort((a, b) => b.value_cad - a.value_cad)
}

export function normalizeToBase100(values: { date: string; value: number }[]): PortfolioSeriesPoint[] {
  const firstPositive = values.find((row) => row.value > 0)
  const base = firstPositive?.value ?? values[0]?.value ?? 0

  return values.map((row) => ({
    date: row.date,
    value_cad: row.value,
    normalized: base <= 0 ? 0 : round2((row.value / base) * 100),
  }))
}
