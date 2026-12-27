'use server'

import { format, subMonths, subYears } from 'date-fns'
import { createServerSupabaseClient } from '@/ssr/client'
import { getInvestmentAccounts } from '@/lib/investments/accounts'
import { getBenchmarkSeriesCad } from '@/lib/investments/benchmark'
import { createFxToCadResolver } from '@/lib/investments/fx-resolver'
import { getFxRate, getFxRateSeries } from '@/lib/investments/fx'
import {
  getHistoricalSeriesForSecurity,
  getCachedQuoteSnapshots,
} from '@/lib/investments/market-data'
import { makePositionKey, sortTransactionsAscending } from '@/lib/investments/positions'
import { deriveHoldingsAndRealized } from '@/lib/investments/ledger'
import { getInvestmentHoldingOverrides } from '@/lib/investments/holding-overrides'
import { getInvestmentTransactions } from '@/lib/investments/transactions'
import type {
  BenchmarkSeriesPoint,
  InvestmentAllocationData,
  InvestmentDashboardData,
  InvestmentHoldingOverride,
  InvestmentRealizedData,
  InvestmentSecurity,
  InvestmentTimeRange,
  InvestmentTransaction,
  PortfolioSeriesPoint,
} from '@/lib/investments/types'
import {
  addDays,
  CAD_CURRENCY,
  getDateInterval,
  normalizeCurrency,
  normalizeToBase100,
  round2,
  toAllocationSlices,
  toIsoDate,
} from '@/lib/investments/utils'

function todayDate(): string {
  return format(new Date(), 'yyyy-MM-dd')
}

function toRangeStartDate(range: InvestmentTimeRange, endDate: string): string {
  const end = new Date(`${endDate}T12:00:00.000Z`)

  switch (range) {
    case '1M':
      return format(subMonths(end, 1), 'yyyy-MM-dd')
    case '3M':
      return format(subMonths(end, 3), 'yyyy-MM-dd')
    case '1Y':
      return format(subYears(end, 1), 'yyyy-MM-dd')
    case 'ALL':
      return '2020-01-01'
    default:
      return format(subYears(end, 1), 'yyyy-MM-dd')
  }
}

function buildSecurityMap(transactions: InvestmentTransaction[]): Map<string, InvestmentSecurity> {
  const map = new Map<string, InvestmentSecurity>()
  for (const tx of transactions) {
    if (tx.security) {
      map.set(tx.security.id, tx.security)
    }
  }
  return map
}

function buildHoldingOverrideMap(overrides: InvestmentHoldingOverride[]): Map<string, InvestmentHoldingOverride> {
  const map = new Map<string, InvestmentHoldingOverride>()
  for (const override of overrides) {
    map.set(makePositionKey(override.account_type_id, override.security_id), override)
  }
  return map
}

function addOverrideSecuritiesToMap(
  securityById: Map<string, InvestmentSecurity>,
  overrides: InvestmentHoldingOverride[],
): void {
  for (const override of overrides) {
    if (override.security) {
      securityById.set(override.security.id, override.security)
    }
    if (override.override_security) {
      securityById.set(override.override_security.id, override.override_security)
    }
  }
}

function buildHistoryLookupByDate(
  history: Array<{ date: string; close: number; currency: string }>,
  dates: string[],
): Map<string, { close: number; currency: string }> {
  const byDate = new Map<string, { close: number; currency: string }>()
  if (history.length === 0 || dates.length === 0) return byDate

  let historyIndex = 0
  let lastPoint: { close: number; currency: string } | null = null

  for (const date of dates) {
    while (historyIndex < history.length && history[historyIndex].date <= date) {
      lastPoint = {
        close: history[historyIndex].close,
        currency: history[historyIndex].currency,
      }
      historyIndex += 1
    }

    if (lastPoint) {
      byDate.set(date, lastPoint)
    }
  }

  return byDate
}

async function buildPortfolioSeriesCad(input: {
  transactions: InvestmentTransaction[]
  securityById: Map<string, InvestmentSecurity>
  startDate: string
  endDate: string
  fxToCadResolver: (currency: string, date: string) => Promise<number>
}): Promise<PortfolioSeriesPoint[]> {
  const ordered = sortTransactionsAscending(input.transactions)
  const dates = getDateInterval(input.startDate, input.endDate)

  if (ordered.length === 0 || dates.length === 0) return []

  const txByDate = new Map<string, InvestmentTransaction[]>()
  for (const tx of ordered) {
    const existing = txByDate.get(tx.trade_date) ?? []
    existing.push(tx)
    txByDate.set(tx.trade_date, existing)
  }

  const securityIds = Array.from(new Set(ordered.map((tx) => tx.security_id)))
  const historyBySecurity = new Map<string, Array<{ date: string; close: number; currency: string }>>()

  await Promise.all(
    securityIds.map(async (securityId) => {
      const security = input.securityById.get(securityId)
      if (!security) return

      const rows = await getHistoricalSeriesForSecurity(security, {
        startDate: addDays(input.startDate, -10),
        endDate: addDays(input.endDate, 1),
        allowFetch: false,
      })

      historyBySecurity.set(securityId, rows)
    }),
  )

  const historyLookupBySecurity = new Map<string, Map<string, { close: number; currency: string }>>()
  for (const securityId of securityIds) {
    const history = historyBySecurity.get(securityId) ?? []
    historyLookupBySecurity.set(securityId, buildHistoryLookupByDate(history, dates))
  }

  const positions = new Map<
    string,
    {
      securityId: string
      quantity: number
      lastTradePrice: number
      quoteCurrency: string
    }
  >()

  const seriesValues: Array<{ date: string; value: number }> = []

  for (const date of dates) {
    const dayTransactions = txByDate.get(date) ?? []
    for (const tx of dayTransactions) {
      const key = makePositionKey(tx.account_type_id, tx.security_id)
      const current = positions.get(key) ?? {
        securityId: tx.security_id,
        quantity: 0,
        lastTradePrice: tx.unit_price,
        quoteCurrency: tx.security?.quote_currency ?? tx.trade_currency,
      }

      if (tx.transaction_type === 'BUY' || tx.transaction_type === 'DRIP') {
        current.quantity += tx.quantity
      } else if (tx.transaction_type === 'SELL') {
        current.quantity = Math.max(0, current.quantity - tx.quantity)
      }

      current.lastTradePrice = tx.unit_price
      current.quoteCurrency = tx.security?.quote_currency ?? tx.trade_currency
      positions.set(key, current)
    }

    let portfolioValueCad = 0

    for (const position of positions.values()) {
      if (position.quantity <= 0) continue

      const historyPoint = historyLookupBySecurity.get(position.securityId)?.get(date)

      const closePrice = historyPoint?.close ?? position.lastTradePrice
      const closeCurrency = historyPoint?.currency ?? position.quoteCurrency

      const fx =
        closeCurrency.toUpperCase() === CAD_CURRENCY
          ? 1
          : await input.fxToCadResolver(closeCurrency, date)

      portfolioValueCad += position.quantity * closePrice * fx
    }

    seriesValues.push({
      date,
      value: round2(portfolioValueCad),
    })
  }

  return normalizeToBase100(seriesValues)
}

function computeDayChangePct(totalValueCad: number, dayChangeCad: number): number {
  const previousValue = totalValueCad - dayChangeCad
  if (previousValue <= 0) return 0
  return round2((dayChangeCad / previousValue) * 100)
}

function mergeBenchmarkWithPortfolioDates(
  portfolioSeries: PortfolioSeriesPoint[],
  benchmarkSeries: BenchmarkSeriesPoint[],
): BenchmarkSeriesPoint[] {
  const benchmarkByDate = new Map(benchmarkSeries.map((row) => [row.date, row]))

  const aligned: BenchmarkSeriesPoint[] = []
  let lastKnown: BenchmarkSeriesPoint | null = null

  for (const point of portfolioSeries) {
    const exact = benchmarkByDate.get(point.date)
    if (exact) {
      aligned.push(exact)
      lastKnown = exact
      continue
    }

    if (lastKnown) {
      aligned.push({
        date: point.date,
        value_cad: lastKnown.value_cad,
        normalized: lastKnown.normalized,
      })
    }
  }

  return aligned
}

function computeShareCountSlices(holdings: InvestmentDashboardData['holdings']) {
  const quantityByTicker = new Map<string, number>()
  for (const holding of holdings) {
    quantityByTicker.set(
      holding.ticker,
      (quantityByTicker.get(holding.ticker) ?? 0) + holding.quantity,
    )
  }

  const totalQuantity = Array.from(quantityByTicker.values()).reduce((sum, value) => sum + value, 0)
  if (totalQuantity <= 0) return []

  return Array.from(quantityByTicker.entries())
    .map(([label, quantity]) => ({
      label,
      quantity: round2(quantity),
      pct: round2((quantity / totalQuantity) * 100),
    }))
    .sort((a, b) => b.quantity - a.quantity)
}

async function loadPortfolioData(range: InvestmentTimeRange) {
  const endDate = todayDate()
  const startDate = toRangeStartDate(range, endDate)

  const [accounts, transactions, holdingOverrides] = await Promise.all([
    getInvestmentAccounts(),
    getInvestmentTransactions(),
    getInvestmentHoldingOverrides(),
  ])

  return { accounts, transactions, holdingOverrides, startDate, endDate }
}

async function loadValuationInputs(portfolio: Awaited<ReturnType<typeof loadPortfolioData>>) {
  const { transactions, holdingOverrides, startDate, endDate } = portfolio
  const securityById = buildSecurityMap(transactions)
  addOverrideSecuritiesToMap(securityById, holdingOverrides)

  const fxCurrencies = new Set<string>()
  for (const security of securityById.values()) {
    const currency = security.quote_currency.trim().toUpperCase()
    if (currency !== CAD_CURRENCY) {
      fxCurrencies.add(currency)
    }
  }
  for (const tx of transactions) {
    const currency = tx.trade_currency.trim().toUpperCase()
    if (currency !== CAD_CURRENCY) {
      fxCurrencies.add(currency)
    }
  }

  const prefetchedFxByCurrency = new Map<string, Map<string, number>>()
  const [quoteBySecurityId] = await Promise.all([
    getCachedQuoteSnapshots(Array.from(securityById.keys())),
    Promise.all(Array.from(fxCurrencies).map(async (currency) => {
      const series = await getFxRateSeries(currency, 'CAD', startDate, endDate)
      prefetchedFxByCurrency.set(currency, series)
    })),
  ])

  const fxToCadResolver = createFxToCadResolver(prefetchedFxByCurrency, getFxRate)

  return {
    transactions,
    securityById,
    quoteBySecurityId,
    holdingOverrideByPositionKey: buildHoldingOverrideMap(holdingOverrides),
    fxToCadResolver,
    valuationDate: endDate,
  }
}

export async function getInvestmentDashboardData(input?: {
  range?: InvestmentTimeRange
}): Promise<InvestmentDashboardData> {
  const portfolio = await loadPortfolioData(input?.range ?? '1Y')
  const { accounts, transactions, startDate, endDate } = portfolio

  if (transactions.length === 0) {
    return {
      primary_currency: 'CAD',
      as_of: null,
      summary: {
        total_value_cad: 0,
        total_cost_basis_cad: 0,
        total_unrealized_pnl_cad: 0,
        total_unrealized_pnl_pct: 0,
        total_realized_pnl_cad: 0,
        day_change_cad: 0,
        day_change_pct: 0,
      },
      holdings: [],
      realized_preview: [],
      portfolio_series: [],
      benchmark_series: [],
      transactions: [],
      accounts,
      has_data: false,
    }
  }

  const valuation = await loadValuationInputs(portfolio)
  const { securityById, fxToCadResolver } = valuation
  const [derived, portfolioSeries, benchmarkSeriesRaw] = await Promise.all([
    deriveHoldingsAndRealized(valuation),
    buildPortfolioSeriesCad({ transactions, securityById, startDate, endDate, fxToCadResolver }),
    getBenchmarkSeriesCad({ startDate, endDate, fxToCadResolver }),
  ])

  const totalValueCad = round2(derived.holdings.reduce((sum, row) => sum + row.market_value_cad, 0))
  const totalCostBasisCad = round2(derived.holdings.reduce((sum, row) => sum + row.cost_basis_cad, 0))
  const totalUnrealizedCad = round2(derived.holdings.reduce((sum, row) => sum + row.unrealized_pnl_cad, 0))
  const dayChangeCad = round2(derived.holdings.reduce((sum, row) => sum + row.day_change_cad, 0))
  const totalUnrealizedPct =
    totalCostBasisCad > 0
      ? round2((totalUnrealizedCad / totalCostBasisCad) * 100)
      : 0

  let asOf: string | null = null
  for (const holding of derived.holdings) {
    if (holding.quote_as_of && (!asOf || holding.quote_as_of > asOf)) {
      asOf = holding.quote_as_of
    }
  }

  const benchmarkSeries = mergeBenchmarkWithPortfolioDates(portfolioSeries, benchmarkSeriesRaw)

  return {
    primary_currency: 'CAD',
    as_of: asOf,
    summary: {
      total_value_cad: totalValueCad,
      total_cost_basis_cad: totalCostBasisCad,
      total_unrealized_pnl_cad: totalUnrealizedCad,
      total_unrealized_pnl_pct: totalUnrealizedPct,
      total_realized_pnl_cad: derived.totalRealizedCad,
      day_change_cad: dayChangeCad,
      day_change_pct: computeDayChangePct(totalValueCad, dayChangeCad),
    },
    holdings: derived.holdings,
    realized_preview: derived.realizedRows.slice(0, 8),
    portfolio_series: portfolioSeries,
    benchmark_series: benchmarkSeries,
    transactions: transactions.slice(0, 30),
    accounts,
    has_data: true,
  }
}

export async function getInvestmentAllocationData(input?: {
  range?: InvestmentTimeRange
}): Promise<InvestmentAllocationData> {
  const portfolio = await loadPortfolioData(input?.range ?? '1Y')
  const { accounts, transactions } = portfolio

  if (transactions.length === 0) {
    return {
      primary_currency: 'CAD',
      as_of: null,
      holdings: [],
      allocation_by_account: [],
      allocation_by_currency: [],
      allocation_by_security: [],
      share_count_by_security: [],
      accounts,
      has_data: false,
    }
  }

  const valuation = await loadValuationInputs(portfolio)
  const derived = await deriveHoldingsAndRealized(valuation)

  const allocationByAccount = new Map<string, number>()
  const allocationByCurrency = new Map<string, number>()
  const allocationBySecurity = new Map<string, number>()

  let asOf: string | null = null
  for (const holding of derived.holdings) {
    allocationByAccount.set(
      holding.account_name,
      (allocationByAccount.get(holding.account_name) ?? 0) + holding.market_value_cad,
    )

    allocationByCurrency.set(
      holding.current_price_currency,
      (allocationByCurrency.get(holding.current_price_currency) ?? 0) + holding.market_value_cad,
    )

    allocationBySecurity.set(
      holding.ticker,
      (allocationBySecurity.get(holding.ticker) ?? 0) + holding.market_value_cad,
    )

    if (holding.quote_as_of && (!asOf || holding.quote_as_of > asOf)) {
      asOf = holding.quote_as_of
    }
  }

  return {
    primary_currency: 'CAD',
    as_of: asOf,
    holdings: derived.holdings,
    allocation_by_account: toAllocationSlices(allocationByAccount),
    allocation_by_currency: toAllocationSlices(allocationByCurrency),
    allocation_by_security: toAllocationSlices(allocationBySecurity),
    share_count_by_security: computeShareCountSlices(derived.holdings),
    accounts,
    has_data: true,
  }
}

// Preserve the series loader's cache writes with one indexed read when its rates are unused.
async function warmUnusedFxToCadSeries(currency: string, start: string, end: string): Promise<void> {
  const supabase = createServerSupabaseClient()
  const { data: earliest, error } = await supabase
    .from('investment_fx_rates_cache')
    .select('rate_date')
    .eq('base_currency', currency)
    .eq('quote_currency', CAD_CURRENCY)
    .lte('rate_date', end)
    .order('rate_date', { ascending: true })
    .limit(1)
    .maybeSingle()
  if (error) throw error
  if (!earliest || earliest.rate_date > start) {
    await getFxRate(currency, CAD_CURRENCY, earliest ? start : end, { supabaseClient: supabase })
  }
}

export async function getInvestmentRealizedData(input?: {
  accountTypeId?: string
  ticker?: string
  startDate?: string
  endDate?: string
}): Promise<InvestmentRealizedData> {
  const transactions = await getInvestmentTransactions({
    accountTypeId: input?.accountTypeId,
    startDate: input?.startDate ? toIsoDate(input.startDate) : undefined,
    endDate: input?.endDate ? toIsoDate(input.endDate) : undefined,
  })

  const soldPositions = new Set(transactions
    .filter((tx) => tx.transaction_type === 'SELL')
    .map((tx) => makePositionKey(tx.account_type_id, tx.security_id)))
  const empty: InvestmentRealizedData = {
    rows: [],
    totals: { proceeds_cad: 0, cost_basis_cad: 0, realized_pnl_cad: 0 },
  }
  if (soldPositions.size === 0) return empty

  const securityById = buildSecurityMap(transactions)
  const soldTransactions: InvestmentTransaction[] = []
  const soldCurrencies = new Set<string>()
  const heldCurrencies = new Set<string>()
  const tradeCurrencies = new Set<string>()
  for (const tx of transactions) {
    const sold = soldPositions.has(makePositionKey(tx.account_type_id, tx.security_id))
    if (sold) soldTransactions.push(tx)
    const currencies = sold ? soldCurrencies : heldCurrencies
    const trade = normalizeCurrency(tx.trade_currency)
    const security = tx.security ?? securityById.get(tx.security_id)
    currencies.add(trade)
    currencies.add(normalizeCurrency(security?.quote_currency ?? trade))
    if (trade !== CAD_CURRENCY) tradeCurrencies.add(trade)
  }

  const ticker = input?.ticker?.toUpperCase()
  // Realized rows inherit the opening position's ticker. Replay ambiguous joins.
  if (ticker && soldTransactions.every((tx) => {
    const security = securityById.get(tx.security_id)
    return security?.ticker && tx.security?.id === tx.security_id &&
      tx.security.ticker === security.ticker && security.ticker.toUpperCase() !== ticker
  })) return empty

  const valuationDate = todayDate()
  const dateBounds = transactions.reduce(
    (acc, tx) => ({
      start: tx.trade_date < acc.start ? tx.trade_date : acc.start,
      end: tx.trade_date > acc.end ? tx.trade_date : acc.end,
    }),
    { start: valuationDate, end: valuationDate },
  )

  // Scalar lookups can prime later rates. Prune only when every held lookup is covered by a series.
  const keepFullLedger = dateBounds.end > toIsoDate(new Date()) ||
    [...heldCurrencies].some((currency) => currency !== CAD_CURRENCY && !tradeCurrencies.has(currency))

  const prefetchedFxByCurrency = new Map<string, Map<string, number>>()
  await Promise.all(
    [...tradeCurrencies].map(async (currency) => {
      if (!keepFullLedger && !soldCurrencies.has(currency)) {
        await warmUnusedFxToCadSeries(currency, dateBounds.start, dateBounds.end)
        return
      }
      const series = await getFxRateSeries(currency, 'CAD', dateBounds.start, dateBounds.end)
      prefetchedFxByCurrency.set(currency, series)
    }),
  )

  const fxToCadResolver = createFxToCadResolver(prefetchedFxByCurrency, getFxRate)

  const { realizedRows } = await deriveHoldingsAndRealized({
    transactions: keepFullLedger ? transactions : soldTransactions,
    securityById,
    quoteBySecurityId: new Map(),
    fxToCadResolver,
    valuationDate,
  })

  const filtered = realizedRows.filter((row) => {
    if (ticker && row.ticker.toUpperCase() !== ticker) {
      return false
    }

    if (input?.startDate && row.trade_date < toIsoDate(input.startDate)) {
      return false
    }

    if (input?.endDate && row.trade_date > toIsoDate(input.endDate)) {
      return false
    }

    return true
  })

  return {
    rows: filtered,
    totals: {
      proceeds_cad: round2(filtered.reduce((sum, row) => sum + row.proceeds_cad, 0)),
      cost_basis_cad: round2(filtered.reduce((sum, row) => sum + row.cost_basis_cad, 0)),
      realized_pnl_cad: round2(filtered.reduce((sum, row) => sum + row.realized_pnl_cad, 0)),
    },
  }
}
