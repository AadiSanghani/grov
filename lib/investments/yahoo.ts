import { toIsoDate } from '@/lib/investments/utils'

export interface YahooQuoteResult {
  regularMarketPrice?: number | null
  regularMarketPreviousClose?: number | null
  bid?: number | null
  ask?: number | null
  currency?: string | null
  regularMarketTime?: Date | number | null
  longName?: string | null
  shortName?: string | null
}

interface YahooChartPoint {
  date?: Date
  close?: number | null
  adjclose?: number | null
}

interface YahooChartResult {
  quotes: YahooChartPoint[]
  meta?: { currency?: string }
}

interface YahooFinanceClient {
  quote: (symbol: string, options?: Record<string, unknown>) => Promise<YahooQuoteResult>
  chart: (
    symbol: string,
    options: { period1: string; period2: string; interval?: '1d' | '1wk' | '1mo' },
  ) => Promise<YahooChartResult>
}

let yahooClientPromise: Promise<YahooFinanceClient> | null = null

export async function loadYahooClient(): Promise<YahooFinanceClient> {
  if (!yahooClientPromise) {
    yahooClientPromise = (async () => {
      const importDynamic = new Function('m', 'return import(m)') as (moduleName: string) => Promise<unknown>
      const mod = await importDynamic('yahoo-finance2')
      const YahooFinanceClass = (mod as { default?: unknown }).default ?? mod

      if (typeof YahooFinanceClass !== 'function') {
        throw new Error('Invalid yahoo-finance2 export')
      }

      const client = new (YahooFinanceClass as new (opts?: { suppressNotices?: string[] }) => YahooFinanceClient)({
        suppressNotices: ['yahooSurvey'],
      })

      if (typeof client.quote !== 'function' || typeof client.chart !== 'function') {
        throw new Error('yahoo-finance2 client missing quote/chart methods')
      }

      return client
    })()
  }

  return yahooClientPromise
}

export function dailyCloses(result: YahooChartResult) {
  return (result.quotes ?? [])
    .map((row) => {
      const closeValue = row.close ?? row.adjclose
      const close = closeValue == null ? Number.NaN : Number(closeValue)
      const date = row.date ? toIsoDate(row.date) : ''
      return {
        date,
        close,
      }
    })
    .filter((point) => point.date && Number.isFinite(point.close) && point.close > 0)
    .sort((a, b) => a.date.localeCompare(b.date))
}
