import type { InvestmentSecurity } from '@/lib/investments/types'

export interface SecurityRow {
  id: number
  ticker: string
  yahoo_symbol: string
  name: string | null
  asset_type: string
  quote_currency: string
}

export function mapSecurity(row: SecurityRow): InvestmentSecurity {
  return {
    id: String(row.id),
    ticker: row.ticker,
    yahoo_symbol: row.yahoo_symbol,
    name: row.name,
    asset_type: row.asset_type,
    quote_currency: row.quote_currency,
  }
}
