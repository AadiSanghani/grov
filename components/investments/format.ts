export const quantityFormatter = new Intl.NumberFormat('en-CA', {
  minimumFractionDigits: 0,
  maximumFractionDigits: 6,
})

let lastCurrencyFormatter: { currency: string; formatter: Intl.NumberFormat } | undefined

export function formatCurrencyCad(amount: number): string {
  return formatCurrency(amount, 'CAD')
}

export function formatCurrency(amount: number, currency: string): string {
  if (!lastCurrencyFormatter || lastCurrencyFormatter.currency !== currency) {
    lastCurrencyFormatter = {
      currency,
      formatter: new Intl.NumberFormat('en-CA', {
        style: 'currency',
        currency,
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }),
    }
  }
  return lastCurrencyFormatter.formatter.format(amount)
}

export function formatPercent(value: number): string {
  return `${value >= 0 ? '+' : ''}${value.toFixed(2)}%`
}

export function formatSignedCad(amount: number): string {
  return formatSignedCurrency(amount, 'CAD')
}

export function formatSignedCurrency(amount: number, currency: string): string {
  const formatted = formatCurrency(Math.abs(amount), currency)
  return `${amount >= 0 ? '+' : '-'}${formatted}`
}
