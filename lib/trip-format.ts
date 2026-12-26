import { format } from "date-fns"

export function formatTripDateRange(startDate?: Date | null, endDate?: Date | null): string {
  if (!startDate && !endDate) return "No dates set"
  if (startDate && endDate) {
    return `${format(startDate, "MMM d, yyyy")} - ${format(endDate, "MMM d, yyyy")}`
  }
  if (startDate) return `Starts ${format(startDate, "MMM d, yyyy")}`
  return `Ends ${format(endDate as Date, "MMM d, yyyy")}`
}
