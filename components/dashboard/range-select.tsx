import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"

interface RangeSelectProps {
  value: string
  options: readonly { value: string; label: string }[]
  label: string
  width: string
  disabled?: boolean
  onValueChange: (value: string) => void
}

export function RangeSelect({ value, options, label, width, disabled, onValueChange }: RangeSelectProps) {
  return (
    <Select value={value} disabled={disabled} onValueChange={onValueChange}>
      <SelectTrigger aria-label={label} className={`h-9 ${width} px-3 text-sm`}>
        <SelectValue placeholder="Select range" />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
