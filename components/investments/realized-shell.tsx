"use client"

import { useEffect, useMemo, useRef, useState } from 'react'

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { InvestmentsRealizedTable } from '@/components/investments/realized-table'
import { InvestmentsStateBlock } from '@/components/investments/state-block'
import { formatCurrencyCad, formatSignedCad } from '@/components/investments/format'
import { useInvestmentQuery } from '@/components/investments/use-investment-query'
import { getInvestmentAccounts } from '@/lib/investments/accounts'
import { getInvestmentRealizedData } from '@/lib/investments/portfolio'

const initialFilters = { accountTypeId: 'all', ticker: '', startDate: '', endDate: '' }

function queryRealized({ accountTypeId, ticker, startDate, endDate } = initialFilters) {
  return Promise.all([
    getInvestmentAccounts(),
    getInvestmentRealizedData({
      accountTypeId: accountTypeId === 'all' ? undefined : accountTypeId,
      ticker: ticker.trim().toUpperCase() || undefined,
      startDate: startDate || undefined,
      endDate: endDate || undefined,
    }),
  ])
}

function RealizedLoadingState() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-28" />
      <Skeleton className="h-[420px]" />
    </div>
  )
}

export function InvestmentsRealizedShell() {
  const [filters, setFilters] = useState(initialFilters)
  const tickerTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const { data: result, loading, error, loadData, invalidate } = useInvestmentQuery(queryRealized, 'Failed to load realized data')
  const [accounts, data] = result ?? [[], null]
  useEffect(() => () => clearTimeout(tickerTimer.current), [])

  function refresh(next = filters) {
    clearTimeout(tickerTimer.current)
    void loadData(next)
  }

  function updateFilter(key: keyof typeof filters, value: string) {
    const next = { ...filters, [key]: value }
    setFilters(next)
    if (key === 'ticker') {
      invalidate()
      clearTimeout(tickerTimer.current)
      tickerTimer.current = setTimeout(() => void loadData(next), 250)
    } else {
      refresh(next)
    }
  }

  const totals = useMemo(() => data?.totals, [data])

  if (loading && !data) {
    return <RealizedLoadingState />
  }

  if (error && !data) {
    return (
      <InvestmentsStateBlock
        title="Unable to load realized P/L"
        description={error}
        actionLabel="Try again"
        onAction={() => refresh()}
      />
    )
  }

  if (!data) {
    return (
      <InvestmentsStateBlock
        title="No realized data"
        description="No realized data is available right now."
      />
    )
  }

  const realizedClass = data.totals.realized_pnl_cad >= 0 ? 'text-primary' : 'text-destructive'

  return (
    <div className="space-y-4" aria-busy={loading}>
      {loading && <p role="status" className="text-sm text-muted-foreground">Updating investments… Showing previously loaded data.</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error} Showing previously loaded data.{' '}
        <button className="underline" disabled={loading} onClick={() => refresh()}>Retry</button>
      </p>}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle>Filters</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
            <div className="space-y-1.5">
              <Label htmlFor="realized-account-filter">Account</Label>
              <Select value={filters.accountTypeId} onValueChange={(value) => updateFilter('accountTypeId', value)}>
                <SelectTrigger id="realized-account-filter">
                  <SelectValue placeholder="All accounts" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All accounts</SelectItem>
                  {accounts.map((account) => (
                    <SelectItem key={account.id} value={account.id}>
                      {account.account_name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="realized-ticker-filter">Ticker</Label>
              <Input
                id="realized-ticker-filter"
                value={filters.ticker}
                onChange={(event) => updateFilter('ticker', event.target.value.toUpperCase())}
                placeholder="AAPL"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="realized-start-date">Start date</Label>
              <Input
                id="realized-start-date"
                type="date"
                value={filters.startDate}
                onChange={(event) => updateFilter('startDate', event.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="realized-end-date">End date</Label>
              <Input
                id="realized-end-date"
                type="date"
                value={filters.endDate}
                onChange={(event) => updateFilter('endDate', event.target.value)}
              />
            </div>
          </div>
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Total proceeds</CardTitle>
          </CardHeader>
          <CardContent className="text-2xl font-semibold">{formatCurrencyCad(totals?.proceeds_cad ?? 0)}</CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Total cost basis</CardTitle>
          </CardHeader>
          <CardContent className="text-2xl font-semibold">{formatCurrencyCad(totals?.cost_basis_cad ?? 0)}</CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Realized gain/loss</CardTitle>
          </CardHeader>
          <CardContent className={`text-2xl font-semibold ${realizedClass}`}>
            {formatSignedCad(totals?.realized_pnl_cad ?? 0)}
          </CardContent>
        </Card>
      </div>

      <InvestmentsRealizedTable rows={data.rows} />
    </div>
  )
}
