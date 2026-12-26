'use server'

import { createServerSupabaseClient } from '@/ssr/client'
import { mapSecurity, type SecurityRow } from '@/lib/investments/security-row'
import type { InvestmentSecurity } from '@/lib/investments/types'
import { normalizeCurrency, normalizeTicker } from '@/lib/investments/utils'

const securityColumns = 'id, ticker, yahoo_symbol, name, asset_type, quote_currency'

function quoteFilterValue(value: string): string {
  return `"${value.replace(/["\\]/g, '\\$&')}"`
}

function inferQuoteCurrency(ticker: string): string {
  if (ticker.endsWith('.TO') || ticker.endsWith('.V') || ticker.endsWith('.NE')) {
    return 'CAD'
  }
  return 'USD'
}

export async function getOrCreateSecurityByTicker(input: {
  ticker: string
  quoteCurrency?: string
  name?: string | null
  yahooSymbol?: string
  assetType?: string
}): Promise<InvestmentSecurity> {
  const supabase = createServerSupabaseClient()
  const ticker = normalizeTicker(input.ticker)
  if (!ticker) {
    throw new Error('Ticker is required')
  }

  const yahooSymbol = normalizeTicker(input.yahooSymbol ?? ticker)

  const { data: matches, count, error: lookupError } = await supabase
    .from('investment_securities')
    .select(securityColumns, { count: 'exact' })
    .or(`ticker.eq.${quoteFilterValue(ticker)},yahoo_symbol.eq.${quoteFilterValue(yahooSymbol)}`)

  if (lookupError) throw lookupError
  const exact = matches.find((row) => row.ticker === ticker)
  if (exact) return mapSecurity(exact)

  if (matches.length) {
    // Both columns are unique. A server row cap can hide the exact ticker behind the alias.
    if (count !== matches.length) {
      const { data, error } = await supabase
        .from('investment_securities')
        .select(securityColumns)
        .eq('ticker', ticker)
        .maybeSingle()
      if (error) throw error
      if (data) return mapSecurity(data)
    }
    return mapSecurity(matches[0])
  }

  const quoteCurrency = normalizeCurrency(input.quoteCurrency ?? inferQuoteCurrency(ticker))

  const { data, error } = await supabase
    .from('investment_securities')
    .insert({
      ticker,
      yahoo_symbol: yahooSymbol,
      name: input.name?.trim() || null,
      asset_type: input.assetType?.trim() || 'stock',
      quote_currency: quoteCurrency,
    })
    .select(securityColumns)
    .single()

  if (error) throw error

  return mapSecurity(data as SecurityRow)
}

export async function ensureBenchmarkSecurity(): Promise<InvestmentSecurity> {
  return getOrCreateSecurityByTicker({
    ticker: '^GSPC',
    yahooSymbol: '^GSPC',
    quoteCurrency: 'USD',
    name: 'S&P 500 Index',
    assetType: 'index',
  })
}
