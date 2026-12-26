'use server'

import { createServerSupabaseClient } from '@/ssr/client'
import { mapSecurity, type SecurityRow } from '@/lib/investments/security-row'
import type { InvestmentSecurity } from '@/lib/investments/types'
import { normalizeCurrency, normalizeTicker } from '@/lib/investments/utils'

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

  const { data: existingByTicker, error: existingByTickerError } = await supabase
    .from('investment_securities')
    .select('id, ticker, yahoo_symbol, name, asset_type, quote_currency')
    .eq('ticker', ticker)
    .maybeSingle()

  if (existingByTickerError) throw existingByTickerError
  if (existingByTicker) return mapSecurity(existingByTicker as SecurityRow)

  const { data: existingByYahooSymbol, error: existingByYahooSymbolError } = await supabase
    .from('investment_securities')
    .select('id, ticker, yahoo_symbol, name, asset_type, quote_currency')
    .eq('yahoo_symbol', yahooSymbol)
    .maybeSingle()

  if (existingByYahooSymbolError) throw existingByYahooSymbolError
  if (existingByYahooSymbol) return mapSecurity(existingByYahooSymbol as SecurityRow)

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
    .select('id, ticker, yahoo_symbol, name, asset_type, quote_currency')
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
