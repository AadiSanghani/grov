import type { InvestmentTransaction } from '@/lib/investments/types'

export function sortTransactionsAscending(transactions: InvestmentTransaction[]): InvestmentTransaction[] {
  return [...transactions].sort((a, b) => {
    if (a.trade_date !== b.trade_date) {
      return a.trade_date < b.trade_date ? -1 : 1
    }

    const aCreatedAt = Date.parse(a.created_at)
    const bCreatedAt = Date.parse(b.created_at)
    if (aCreatedAt !== bCreatedAt) {
      return aCreatedAt - bCreatedAt
    }

    return Number(a.id) - Number(b.id)
  })
}

export function makePositionKey(accountTypeId: string, securityId: string): string {
  return `${accountTypeId}:${securityId}`
}
