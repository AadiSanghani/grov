import { format, startOfMonth, startOfYear, subMonths } from "date-fns"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

const TIMELINE_OPTIONS = [
  { value: "month-to-date", label: "Month to Date", granularity: "daily", start: startOfMonth },
  { value: "last-6-months", label: "Last 6 Months", granularity: "monthly", start: (today: Date) => subMonths(today, 6) },
  { value: "year-to-date", label: "Year to Date", granularity: "monthly", start: startOfYear },
  { value: "all-time", label: "All Time", granularity: "monthly", start: () => new Date(2020, 0, 1) },
] as const

export function getAccountTimeline(timeline: string | null) {
  return TIMELINE_OPTIONS.find((option) => option.value === timeline) ?? TIMELINE_OPTIONS[0]
}

export function getAccountDateRange(timeline: string) {
  const preset = getAccountTimeline(timeline)
  const today = new Date()
  // Include tomorrow locally so records dated in UTC are included across time zones.
  const tomorrow = new Date(today)
  tomorrow.setDate(tomorrow.getDate() + 1)
  return {
    startDate: format(preset.start(today), "yyyy-MM-dd"),
    endDate: format(tomorrow, "yyyy-MM-dd"),
    granularity: preset.granularity,
  }
}

export function AccountTimelinePicker({ value, onValueChange }: {
  value: string
  onValueChange: (value: string) => void
}) {
  return (
    <Select value={value} onValueChange={onValueChange}>
      <SelectTrigger className="w-full sm:w-[180px]" aria-label="Select timeline range">
        <SelectValue placeholder="Select timeline" />
      </SelectTrigger>
      <SelectContent>
        {TIMELINE_OPTIONS.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
