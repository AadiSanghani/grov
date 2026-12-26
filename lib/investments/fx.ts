'use server'

import { dailyCloses, loadYahooClient } from '@/lib/investments/yahoo'
import { createServerSupabaseClient } from '@/ssr/client'
import type { SupabaseClient } from '@supabase/supabase-js'
import { addDays, getDateInterval, isDateOnly, normalizeCurrency, toIsoDate } from '@/lib/investments/utils'

interface FxRateRow {
  base_currency: string
  quote_currency: string
  rate_date: string
  rate: string | number
}

function pickHistoricalCloseOnOrBeforeDate(
  points: Array<{ date: string; close: number }>,
  targetDate: string,
): number | null {
  for (let index = points.length - 1; index >= 0; index -= 1) {
    if (points[index].date <= targetDate) {
      return points[index].close
    }
  }
  return null
}

async function fetchRateFromYahoo(baseCurrency: string, quoteCurrency: string, date: string): Promise<number> {
  const client = await loadYahooClient()

  const directTicker = `${baseCurrency}${quoteCurrency}=X`
  const inverseTicker = `${quoteCurrency}${baseCurrency}=X`

  const lookupHistorical = async (symbol: string): Promise<number | null> => {
    const result = await client.chart(symbol, {
      period1: addDays(date, -14),
      period2: addDays(date, 1),
      interval: '1d',
    })

    return pickHistoricalCloseOnOrBeforeDate(dailyCloses(result), date)
  }

  try {
    const directHistorical = await lookupHistorical(directTicker)
    if (directHistorical != null && directHistorical > 0) {
      return directHistorical
    }
  } catch {
    // Continue to inverse/live fallback below.
  }

  try {
    const inverseHistorical = await lookupHistorical(inverseTicker)
    if (inverseHistorical != null && inverseHistorical > 0) {
      return 1 / inverseHistorical
    }
  } catch {
    // Continue to live fallback below.
  }

  try {
    const directQuote = await client.quote(directTicker)
    const direct = Number(directQuote.regularMarketPrice ?? directQuote.regularMarketPreviousClose)
    if (Number.isFinite(direct) && direct > 0) {
      return direct
    }
  } catch {
    // Continue to inverse quote fallback.
  }

  const inverseQuote = await client.quote(inverseTicker)
  const inverse = Number(inverseQuote.regularMarketPrice ?? inverseQuote.regularMarketPreviousClose)
  if (Number.isFinite(inverse) && inverse > 0) {
    return 1 / inverse
  }

  throw new Error(`Unable to fetch FX rate for ${baseCurrency}/${quoteCurrency}`)
}

export async function getFxRate(
  fromCurrency: string,
  toCurrency: string,
  dateInput?: string | Date,
  options?: {
    supabaseClient?: SupabaseClient
  },
): Promise<number> {
  const baseCurrency = normalizeCurrency(fromCurrency)
  const quoteCurrency = normalizeCurrency(toCurrency)

  if (!baseCurrency || !quoteCurrency) {
    throw new Error('Both currencies are required')
  }

  if (baseCurrency === quoteCurrency) {
    return 1
  }

  const requestedDate = toIsoDate(dateInput ?? new Date())
  const today = toIsoDate(new Date())
  const rateDate = requestedDate > today ? today : requestedDate

  const supabase = options?.supabaseClient ?? createServerSupabaseClient()

  // PostgreSQL accepts date forms that the freshness check below cannot parse.
  if (!isDateOnly(rateDate)) {
    const { data: exactRate, error: exactRateError } = await supabase
      .from('investment_fx_rates_cache')
      .select('base_currency, quote_currency, rate_date, rate')
      .eq('base_currency', baseCurrency)
      .eq('quote_currency', quoteCurrency)
      .eq('rate_date', rateDate)
      .maybeSingle()

    if (exactRateError) throw exactRateError
    if (exactRate) {
      return Number((exactRate as FxRateRow).rate)
    }
  }

  const { data: latestPriorRate, error: latestPriorRateError } = await supabase
    .from('investment_fx_rates_cache')
    .select('base_currency, quote_currency, rate_date, rate')
    .eq('base_currency', baseCurrency)
    .eq('quote_currency', quoteCurrency)
    .lte('rate_date', rateDate)
    .order('rate_date', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (latestPriorRateError) throw latestPriorRateError

  if (latestPriorRate) {
    const row = latestPriorRate as FxRateRow
    const staleMs = Date.parse(`${rateDate}T00:00:00Z`) - Date.parse(`${row.rate_date}T00:00:00Z`)
    if (staleMs <= 7 * 24 * 60 * 60 * 1000) {
      return Number(row.rate)
    }
  }

  const fetchedRate = await fetchRateFromYahoo(baseCurrency, quoteCurrency, rateDate)

  const { error: upsertError } = await supabase
    .from('investment_fx_rates_cache')
    .upsert(
      {
        base_currency: baseCurrency,
        quote_currency: quoteCurrency,
        rate_date: rateDate,
        rate: fetchedRate,
        source: 'yahoo',
        payload: null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'base_currency,quote_currency,rate_date' },
    )

  if (upsertError) throw upsertError

  return fetchedRate
}

export async function getFxRateSeries(
  fromCurrency: string,
  toCurrency: string,
  startDateInput: string | Date,
  endDateInput: string | Date,
  options?: {
    supabaseClient?: SupabaseClient
  },
): Promise<Map<string, number>> {
  const baseCurrency = normalizeCurrency(fromCurrency)
  const quoteCurrency = normalizeCurrency(toCurrency)
  const startDate = toIsoDate(startDateInput)
  const requestedEndDate = toIsoDate(endDateInput)
  const today = toIsoDate(new Date())
  const endDate = requestedEndDate > today ? today : requestedEndDate
  const dates = getDateInterval(startDate, endDate)

  const series = new Map<string, number>()
  if (dates.length === 0) return series

  if (baseCurrency === quoteCurrency) {
    for (const date of dates) {
      series.set(date, 1)
    }
    return series
  }

  const supabase = options?.supabaseClient ?? createServerSupabaseClient()

  const [
    { data: priorRow, error: priorError },
    { data: rangeRows, error: rangeError },
  ] = await Promise.all([
    supabase
      .from('investment_fx_rates_cache')
      .select('rate')
      .eq('base_currency', baseCurrency)
      .eq('quote_currency', quoteCurrency)
      .lt('rate_date', startDate)
      .order('rate_date', { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabase
      .from('investment_fx_rates_cache')
      .select('rate_date, rate')
      .eq('base_currency', baseCurrency)
      .eq('quote_currency', quoteCurrency)
      .gte('rate_date', startDate)
      .lte('rate_date', endDate)
      .order('rate_date', { ascending: true }),
  ])

  if (priorError) throw priorError
  if (rangeError) throw rangeError

  const exactRates = new Map<string, number>()
  for (const row of rangeRows ?? []) {
    exactRates.set(row.rate_date, Number(row.rate))
  }

  let lastRate = priorRow ? Number(priorRow.rate) : null

  if (lastRate == null && exactRates.size === 0) {
    const fallback = await getFxRate(baseCurrency, quoteCurrency, endDate, options)
    for (const date of dates) {
      series.set(date, fallback)
    }
    return series
  }

  if (lastRate == null) {
    lastRate = exactRates.get(startDate) ?? await getFxRate(baseCurrency, quoteCurrency, startDate, options)
  }

  for (const date of dates) {
    const exact = exactRates.get(date)
    if (exact != null) {
      lastRate = exact
    }

    if (lastRate != null) {
      series.set(date, lastRate)
    }
  }

  return series
}

export async function warmDefaultFxPairs(
  dateInput?: string | Date,
  options?: {
    supabaseClient?: SupabaseClient
  },
): Promise<void> {
  await Promise.all([
    getFxRate('USD', 'CAD', dateInput, options),
    getFxRate('CAD', 'USD', dateInput, options),
  ])
}
