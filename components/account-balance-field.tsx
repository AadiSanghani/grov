import { Input } from "@/components/ui/input"
import { readMoneyInput } from "@/lib/money-input"

export function AccountBalanceField({ value, error, onChange }: {
  value: string
  error?: string
  onChange: (amount: string, displayAmount: string) => void
}) {
  return (
    <div>
      <label className="text-base font-medium mb-2 block">Balance</label>
      <Input
        type="text"
        value={value}
        className="w-full text-lg"
        placeholder="$0.00"
        aria-invalid={!!error}
        onChange={event => {
          const { amount, displayAmount } = readMoneyInput(event.target.value)
          onChange(amount, displayAmount)
        }}
      />
      {error && <p className="text-sm text-destructive mt-1">{error}</p>}
    </div>
  )
}
