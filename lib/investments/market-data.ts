'use server'

import { dailyCloses, loadYahooClient, type YahooQuoteResult } from '@/lib/investments/yahoo'
import { createServerSupabaseClient } from '@/ssr/client'
import type { SupabaseClient } from '@supabase/supabase-js'
import type {
  InvestmentHistoryPoint,
  InvestmentQuoteSnapshot,
  InvestmentSecurity,
} from '@/lib/investments/types'
import { addDays, normalizeCurrency, round2, toIsoDate } from '@/lib/investments/utils'

interface QuoteCacheRow {
  security_id: number
  quote_currency: string
  price: string | number
  previous_close: string | number | null
  as_of: string
  source: string
}

interface HistoryCacheRow {
  security_id: number
  price_date: string
  close_price: string | number
  quote_currency: string
}

interface QuoteProviderResult {
  price: number
  previousClose: number | null
  currency: string
  asOf: string
  name: string | null
  payload: Record<string, unknown>
}

interface HistoryRange {
  startDate: string
  endDate: string
  allowFetch?: boolean
  supabaseClient?: SupabaseClient
}

const QUOTE_MAX_AGE_MINUTES = 4 * 60

function daysToMs(days: number): number {
  return days * 24 * 60 * 60 * 1000
}

function pickQuotePrice(quote: YahooQuoteResult): number {
  const candidates = [
    quote.regularMarketPrice,
    quote.regularMarketPreviousClose,
    quote.bid,
    quote.ask,
  ]
    .map((value) => (value == null ? Number.NaN : Number(value)))
    .filter((value) => Number.isFinite(value) && value > 0)

  return candidates[0] ?? Number.NaN
}

function isQuoteFresh(asOfIso: string): boolean {
  const asOfMs = Date.parse(asOfIso)
  if (!Number.isFinite(asOfMs)) return false
  return Date.now() - asOfMs <= QUOTE_MAX_AGE_MINUTES * 60 * 1000
}

async function fetchProviderQuote(yahooSymbol: string): Promise<QuoteProviderResult> {
  const client = await loadYahooClient()
  const quote = await client.quote(yahooSymbol)

  const price = pickQuotePrice(quote)
  if (!Number.isFinite(price) || price <= 0) {
    throw new Error(`Yahoo did not return a valid quote for ${yahooSymbol}`)
  }

  const currency = normalizeCurrency(quote.currency ?? 'USD')
  const previousCloseRaw = quote.regularMarketPreviousClose
  const previousClose =
    previousCloseRaw != null && Number(previousCloseRaw) > 0
      ? Number(previousCloseRaw)
      : null

  const asOf =
    quote.regularMarketTime instanceof Date
      ? quote.regularMarketTime.toISOString()
      : typeof quote.regularMarketTime === 'number'
        ? new Date(quote.regularMarketTime * 1000).toISOString()
        : new Date().toISOString()

  return {
    price,
    previousClose,
    currency,
    asOf,
    name: (quote.longName ?? quote.shortName ?? null)?.trim() || null,
    payload: {
      regularMarketPrice: quote.regularMarketPrice,
      regularMarketPreviousClose: quote.regularMarketPreviousClose,
      bid: quote.bid,
      ask: quote.ask,
      currency,
      regularMarketTime: quote.regularMarketTime,
      longName: quote.longName,
      shortName: quote.shortName,
    },
  }
}

async function fetchProviderHistory(
  yahooSymbol: string,
  startDate: string,
  endDate: string,
): Promise<InvestmentHistoryPoint[]> {
  const client = await loadYahooClient()
  const result = await client.chart(yahooSymbol, {
    period1: startDate,
    period2: endDate,
    interval: '1d',
  })

  const currency = normalizeCurrency(result.meta?.currency ?? 'USD')

  return dailyCloses(result).map((point) => ({
    date: point.date,
    close: round2(point.close),
    currency,
  }))
}

function mapQuoteRow(row: QuoteCacheRow): InvestmentQuoteSnapshot {
  const asOf = row.as_of
  return {
    security_id: String(row.security_id),
    price: Number(row.price),
    previous_close: row.previous_close == null ? null : Number(row.previous_close),
    quote_currency: normalizeCurrency(row.quote_currency),
    as_of: asOf,
    source: row.source,
    stale: !isQuoteFresh(asOf),
  }
}

export async function getCachedQuoteSnapshots(
  securityIds: string[],
): Promise<Map<string, InvestmentQuoteSnapshot>> {
  if (securityIds.length === 0) return new Map()

  const ids = Array.from(new Set(securityIds.map((id) => Number(id))))

  const supabase = createServerSupabaseClient()
  const { data, error } = await supabase
    .from('investment_quotes_cache')
    .select('security_id, quote_currency, price, previous_close, as_of, source')
    .in('security_id', ids)

  if (error) throw error

  const map = new Map<string, InvestmentQuoteSnapshot>()
  for (const row of (data as QuoteCacheRow[] | null) ?? []) {
    map.set(String(row.security_id), mapQuoteRow(row))
  }

  return map
}

export async function refreshQuoteCacheForSecurity(
  security: InvestmentSecurity,
  options?: {
    supabaseClient?: SupabaseClient
  },
): Promise<InvestmentQuoteSnapshot | null> {
  const supabase = options?.supabaseClient ?? createServerSupabaseClient()

  try {
    const quote = await fetchProviderQuote(security.yahoo_symbol)

    const { error: upsertError } = await supabase
      .from('investment_quotes_cache')
      .upsert(
        {
          security_id: Number(security.id),
          quote_currency: quote.currency,
          price: quote.price,
          previous_close: quote.previousClose,
          as_of: quote.asOf,
          source: 'yahoo',
          payload: quote.payload,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'security_id' },
      )

    if (upsertError) throw upsertError

    const nameChanged = quote.name !== null && quote.name !== security.name
    const currencyChanged = quote.currency !== security.quote_currency
    if (nameChanged || currencyChanged) {
      await supabase
        .from('investment_securities')
        .update({
          ...(nameChanged && { name: quote.name }),
          ...(currencyChanged && { quote_currency: quote.currency }),
          updated_at: new Date().toISOString(),
        })
        .eq('id', Number(security.id))
    }

    return {
      security_id: security.id,
      price: round2(quote.price),
      previous_close: quote.previousClose != null ? round2(quote.previousClose) : null,
      quote_currency: quote.currency,
      as_of: quote.asOf,
      source: 'yahoo',
      stale: false,
    }
  } catch (error) {
    const { data: fallback, error: fallbackError } = await supabase
      .from('investment_quotes_cache')
      .select('security_id, quote_currency, price, previous_close, as_of, source')
      .eq('security_id', Number(security.id))
      .maybeSingle()

    if (fallbackError) throw fallbackError
    if (fallback) {
      const snapshot = mapQuoteRow(fallback as QuoteCacheRow)
      return {
        ...snapshot,
        stale: true,
      }
    }

    console.error(`Failed to fetch quote for ${security.ticker}:`, error)
    return null
  }
}

export async function getHistoricalSeriesForSecurity(
  security: InvestmentSecurity,
  input: HistoryRange,
): Promise<InvestmentHistoryPoint[]> {
  return loadHistory(security, input, 'series')
}

async function loadHistory(
  security: InvestmentSecurity,
  input: HistoryRange,
  purpose: 'series' | 'warm',
): Promise<InvestmentHistoryPoint[]> {
  const supabase = input.supabaseClient ?? createServerSupabaseClient()
  const startDate = toIsoDate(input.startDate)
  const endDate = toIsoDate(input.endDate)
  const allowFetch = input.allowFetch ?? true

  const { data: cachedRows, error: cachedError } = await supabase
    .from('investment_history_cache')
    .select('security_id, price_date, close_price, quote_currency')
    .eq('security_id', Number(security.id))
    .gte('price_date', startDate)
    .lte('price_date', endDate)
    .order('price_date', { ascending: true })

  if (cachedError) throw cachedError

  const cachedPoints = ((cachedRows as HistoryCacheRow[] | null) ?? []).map((row) => ({
    date: row.price_date,
    close: round2(Number(row.close_price)),
    currency: normalizeCurrency(row.quote_currency),
  }))

  const latestCachedDate = cachedPoints[cachedPoints.length - 1]?.date
  const cacheNeedsExtension =
    !latestCachedDate || Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${latestCachedDate}T00:00:00Z`) > daysToMs(3)

  if (!allowFetch || !cacheNeedsExtension) {
    return cachedPoints
  }

  try {
    const fetchStart = cachedPoints.length > 0 ? addDays(latestCachedDate!, -3) : startDate
    const providerPoints = await fetchProviderHistory(security.yahoo_symbol, fetchStart, addDays(endDate, 1))

    if (providerPoints.length > 0) {
      const upsertRows = providerPoints.map((point) => ({
        security_id: Number(security.id),
        price_date: point.date,
        close_price: point.close,
        quote_currency: point.currency,
        source: 'yahoo',
        payload: null,
        updated_at: new Date().toISOString(),
      }))

      const { error: upsertError } = await supabase
        .from('investment_history_cache')
        .upsert(upsertRows, { onConflict: 'security_id,price_date' })

      if (upsertError) throw upsertError
    }
    if (purpose === 'warm') return cachedPoints

    const { data: mergedRows, error: mergedError } = await supabase
      .from('investment_history_cache')
      .select('security_id, price_date, close_price, quote_currency')
      .eq('security_id', Number(security.id))
      .gte('price_date', startDate)
      .lte('price_date', endDate)
      .order('price_date', { ascending: true })

    if (mergedError) throw mergedError

    return ((mergedRows as HistoryCacheRow[] | null) ?? []).map((row) => ({
      date: row.price_date,
      close: round2(Number(row.close_price)),
      currency: normalizeCurrency(row.quote_currency),
    }))
  } catch (error) {
    console.error(`Failed to refresh history cache for ${security.ticker}:`, error)
    return cachedPoints
  }
}

async function refreshQuoteForRecentHistory(
  security: InvestmentSecurity,
  supabaseClient?: SupabaseClient,
) {
  const quote = await refreshQuoteCacheForSecurity(security, { supabaseClient })
  const today = toIsoDate(new Date())
  const range = { startDate: addDays(today, -420), endDate: addDays(today, 1), supabaseClient }
  return { quote, range }
}

export async function refreshQuoteAndRecentHistory(
  security: InvestmentSecurity,
  options?: {
    supabaseClient?: SupabaseClient
  },
): Promise<{ quoteUpdated: boolean; historyPoints: number }> {
  const { quote, range } = await refreshQuoteForRecentHistory(security, options?.supabaseClient)
  const history = await getHistoricalSeriesForSecurity(security, range)

  return {
    quoteUpdated: Boolean(quote),
    historyPoints: history.length,
  }
}

export async function warmMarketCacheForSecurity(
  security: InvestmentSecurity,
  options?: { supabaseClient?: SupabaseClient },
): Promise<void> {
  const { range } = await refreshQuoteForRecentHistory(security, options?.supabaseClient)
  await loadHistory(security, range, 'warm')
}
