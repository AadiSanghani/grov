"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import Link from "next/link"
import { useParams, useRouter } from "next/navigation"
import { format } from "date-fns"
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  XAxis,
  YAxis,
} from "recharts"
import { ArrowLeft, ChevronRight, MoreHorizontal } from "lucide-react"
import { toast } from "sonner"

import { PageLayout } from "@/components/page-layout"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { TripDialog, toTripDialogValues } from "@/components/trip-dialog"
import { TripSharedLedger } from "@/components/trip-shared-ledger"
import { formatTripDateRange } from "@/lib/trip-format"
import { formatCurrency } from "@/lib/report-summary"
import { getAccounts, type Account } from "@/lib/accounts"
import { getCategories } from "@/lib/categories"
import {
  deleteTrip,
  getTripDetail,
  getTravelTransactionsForTrip,
  setTripTravelTransactions,
  updateTrip,
} from "@/lib/trips"
import { getTripSharedLedger } from "@/lib/trip-shared-ledger"
import { type Category } from "@/lib/categories"
import { findCategoryByValue, getSpendingAmount, isReimbursementTransaction } from "@/lib/utils"

type TripTravelCandidate = Awaited<ReturnType<typeof getTravelTransactionsForTrip>>[number]

export default function TripDetailPage() {
  const params = useParams<{ id: string }>()
  const router = useRouter()
  const tripId = params?.id

  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const requestId = useRef(0)
  const [editOpen, setEditOpen] = useState(false)
  const [actionsOpen, setActionsOpen] = useState(false)
  const [associateOpen, setAssociateOpen] = useState(false)
  const [savingAssociations, setSavingAssociations] = useState(false)
  const [associationSearch, setAssociationSearch] = useState("")
  const [travelCandidates, setTravelCandidates] = useState<TripTravelCandidate[]>([])
  const [selectedAssociationIds, setSelectedAssociationIds] = useState<string[]>([])
  const [detail, setDetail] = useState<Awaited<ReturnType<typeof getTripDetail>> | null>(null)
  const [sharedLedger, setSharedLedger] = useState<Awaited<ReturnType<typeof getTripSharedLedger>> | null>(null)
  const [categories, setCategories] = useState<Category[]>([])
  const [accounts, setAccounts] = useState<Account[]>([])

  const loadData = useCallback(async () => {
    if (!tripId) return
    const request = ++requestId.current
    setLoading(true)
    setLoadError(null)
    try {
      const [detailData, categoriesData, accountsData, sharedLedgerData] = await Promise.all([
        getTripDetail(tripId),
        getCategories(),
        getAccounts(),
        getTripSharedLedger(tripId),
      ])
      if (request !== requestId.current) return
      setDetail(detailData)
      setCategories(categoriesData ?? [])
      setAccounts(accountsData ?? [])
      setSharedLedger(sharedLedgerData)
    } catch (error) {
      console.error("Failed to load trip detail:", error)
      if (request === requestId.current) setLoadError("Unable to load trip details. Please try again.")
    } finally {
      if (request === requestId.current) setLoading(false)
    }
  }, [tripId])

  useEffect(() => {
    void loadData()
    return () => { requestId.current += 1 }
  }, [loadData])

  const dailyChartData = useMemo(() => {
    if (!detail) return []
    return detail.metrics.dailySpend.map((point) => ({
      ...point,
      label: format(new Date(`${point.date}T12:00:00`), "MMM d"),
    }))
  }, [detail])

  const filteredTravelCandidates = useMemo(() => {
    const search = associationSearch.trim().toLowerCase()
    if (!search) return travelCandidates
    return travelCandidates.filter(({ transaction }) => {
      const dateLabel = format(transaction.date, "MMM d, yyyy").toLowerCase()
      return (
        transaction.merchant.toLowerCase().includes(search) ||
        dateLabel.includes(search)
      )
    })
  }, [associationSearch, travelCandidates])

  const loadTravelCandidates = useCallback(async () => {
    if (!tripId) return
    try {
      const rows = await getTravelTransactionsForTrip(tripId)
      setTravelCandidates(rows)
      setSelectedAssociationIds(
        rows
          .filter((row) => row.associated && row.transaction.id)
          .map((row) => row.transaction.id as string)
      )
    } catch (error) {
      console.error("Failed to load travel candidates:", error)
      toast.error("Failed to load travel transactions")
      setTravelCandidates([])
      setSelectedAssociationIds([])
    }
  }, [tripId])

  if (!tripId) {
    return (
      <PageLayout title="Trip" description="Unable to load trip.">
        <p className="text-sm text-muted-foreground">Missing trip id.</p>
      </PageLayout>
    )
  }

  if (loading && detail?.trip.id !== tripId) {
    return (
      <PageLayout title="Trip" description="Loading trip details…">
        <p className="text-sm text-muted-foreground">Loading…</p>
      </PageLayout>
    )
  }

  if (detail?.trip.id !== tripId || !sharedLedger) {
    return (
      <PageLayout title="Trip" description="Unable to load trip.">
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            {loadError ?? "This trip does not exist or you no longer have access."}
          </p>
          <Button variant="outline" onClick={() => void loadData()}>Retry</Button>
          <Button asChild variant="outline">
            <Link href="/trips">
              <ArrowLeft className="h-4 w-4" />
              Back to trips
            </Link>
          </Button>
        </div>
      </PageLayout>
    )
  }

  const { trip, metrics, transactions } = detail
  return (
    <PageLayout
      title={trip.name}
      description={formatTripDateRange(trip.start_date, trip.end_date)}
      action={
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            onClick={async () => {
              setAssociateOpen(true)
              await loadTravelCandidates()
            }}
          >
            Associate transactions
          </Button>
          <Popover open={actionsOpen} onOpenChange={setActionsOpen}>
            <PopoverTrigger asChild>
              <Button variant="outline" size="icon" aria-label="Trip actions">
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-40 p-1">
              <Button
                type="button"
                variant="ghost"
                className="w-full justify-start"
                onClick={() => {
                  setActionsOpen(false)
                  setEditOpen(true)
                }}
              >
                Edit trip
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="w-full justify-start text-destructive hover:text-destructive"
                onClick={async () => {
                  setActionsOpen(false)
                  try {
                    await deleteTrip(tripId)
                    toast.success("Trip deleted")
                    router.push("/trips")
                  } catch (error) {
                    console.error("Failed to delete trip:", error)
                    toast.error("Failed to delete trip")
                  }
                }}
              >
                Delete trip
              </Button>
            </PopoverContent>
          </Popover>
        </div>
      }
    >
      <div aria-busy={loading} className="text-sm">
        {loading && <p role="status">Updating trip…</p>}
        {loadError && <p role="alert" className="text-destructive">{loadError} Showing previously loaded data.{' '}
          <button className="underline" disabled={loading} onClick={() => void loadData()}>Retry</button>
        </p>}
      </div>
      <Button asChild variant="ghost" className="w-fit px-2">
        <Link href="/trips">
          <ArrowLeft className="h-4 w-4" />
          Back to trips
        </Link>
      </Button>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[
          { label: "Total spend", value: formatCurrency(metrics.totalSpend) },
          { label: "Transactions", value: metrics.transactionCount },
          { label: "Avg/day", value: formatCurrency(metrics.avgPerDay) },
          { label: "Largest expense", value: formatCurrency(metrics.largestExpense) },
        ].map(({ label, value }) => (
          <Card key={label}>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-medium text-muted-foreground">{label}</CardTitle>
            </CardHeader>
            <CardContent className="text-2xl font-semibold">{value}</CardContent>
          </Card>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-4">
        <Card className="lg:col-span-3">
          <CardHeader>
            <CardTitle>Daily spend trend</CardTitle>
          </CardHeader>
          <CardContent className="h-[320px]">
            {dailyChartData.length === 0 ? (
              <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
                No trip spending yet.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={dailyChartData} margin={{ top: 10, right: 12, left: 4, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="label" />
                  <YAxis tickFormatter={(value) => `$${value}`} width={56} />
                  <RechartsTooltip formatter={(value: number) => formatCurrency(value)} />
                  <Line
                    type="monotone"
                    dataKey="amount"
                    stroke="var(--primary)"
                    strokeWidth={2.5}
                    dot={{ r: 3 }}
                    activeDot={{ r: 5 }}
                  />
                </LineChart>
              </ResponsiveContainer>
            )}
          </CardContent>
        </Card>

        <Card className="lg:col-span-1">
          <CardHeader>
            <CardTitle>Top categories</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {metrics.topCategories.length === 0 ? (
              <p className="text-sm text-muted-foreground">No category data yet.</p>
            ) : (
              metrics.topCategories.map((entry) => {
                const categoryInfo = findCategoryByValue(categories, entry.category)
                return (
                  <div key={entry.category} className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">
                        {categoryInfo ? (
                          <><span aria-hidden="true" className="mr-2">{categoryInfo.emoji}</span>{categoryInfo.label}</>
                        ) : entry.category}
                      </p>
                    </div>
                    <p className="shrink-0 text-sm font-semibold">{formatCurrency(entry.amount)}</p>
                  </div>
                )
              })
            )}
          </CardContent>
        </Card>
      </div>

      <TripSharedLedger
        tripId={tripId}
        accounts={accounts}
        categories={categories}
        {...sharedLedger}
        onAfterChange={loadData}
      />

      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle>Linked transactions</CardTitle>
          <Button asChild variant="outline" size="sm">
            <Link href="/transactions">Open transactions</Link>
          </Button>
        </CardHeader>
        <CardContent>
          {transactions.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              No outgoing transactions linked to this trip yet.
            </p>
          ) : (
            <ul className="space-y-1">
              {transactions.map((transaction) => {
                const categoryInfo = findCategoryByValue(categories, transaction.category)
                const spend = getSpendingAmount(transaction)
                const isReimbursement = isReimbursementTransaction(transaction)
                return (
                  <li
                    key={transaction.id}
                  >
                    <Link
                      href="/transactions"
                      className="flex items-center justify-between gap-2 rounded-lg px-2 py-2 text-left transition-colors hover:bg-muted/50"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">{transaction.merchant}</p>
                        {isReimbursement && (
                          <span className="mt-0.5 inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                            Reimbursement
                          </span>
                        )}
                        <div className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
                          {categoryInfo && (
                            <>
                              <span aria-hidden="true">{categoryInfo.emoji}</span>
                              <span>{categoryInfo.label}</span>
                              <span>·</span>
                            </>
                          )}
                          <span>{format(transaction.date, "MMM d, yyyy")}</span>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <span className="text-sm font-semibold">
                          {formatCurrency(spend)}
                        </span>
                        <ChevronRight className="h-4 w-4 text-muted-foreground" />
                      </div>
                    </Link>
                  </li>
                )
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <TripDialog
        open={editOpen}
        onOpenChange={setEditOpen}
        title="Edit trip"
        submitLabel="Save changes"
        initialValues={toTripDialogValues(trip)}
        onSubmit={async (values) => {
          await updateTrip(tripId, values)
          await loadData()
          toast.success("Trip updated")
        }}
      />

      <Dialog
        open={associateOpen}
        onOpenChange={(nextOpen) => {
          setAssociateOpen(nextOpen)
          if (!nextOpen) {
            setAssociationSearch("")
          }
        }}
      >
        <DialogContent className="max-w-[760px]">
          <DialogHeader>
            <DialogTitle>Associate Travel Transactions</DialogTitle>
          </DialogHeader>

          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Pick transactions categorized as Travel to include in this trip.
            </p>

            <Input
              placeholder="Search merchant or date…"
              value={associationSearch}
              onChange={(e) => setAssociationSearch(e.target.value)}
            />

            <div className="max-h-[360px] space-y-2 overflow-y-auto rounded-md border p-2">
              {filteredTravelCandidates.length === 0 ? (
                <p className="py-10 text-center text-sm text-muted-foreground">
                  No Travel transactions found.
                </p>
              ) : (
                filteredTravelCandidates.map(({ transaction }) => {
                  const transactionId = transaction.id as string
                  const checked = selectedAssociationIds.includes(transactionId)
                  return (
                    <label
                      key={transactionId}
                      className="grid cursor-pointer grid-cols-[auto_8.5rem_minmax(0,1fr)_7.5rem] items-center gap-3 rounded-md border px-3 py-2 hover:bg-muted/30"
                    >
                      <input
                        type="checkbox"
                        className="h-4 w-4 accent-primary"
                        checked={checked}
                        onChange={(e) => {
                          const isChecked = e.currentTarget.checked
                          setSelectedAssociationIds((prev) => {
                            if (isChecked) {
                              return prev.includes(transactionId) ? prev : [...prev, transactionId]
                            }
                            return prev.filter((id) => id !== transactionId)
                          })
                        }}
                      />
                      <span className="text-sm text-muted-foreground">
                        {format(transaction.date, "MMM d, yyyy")}
                      </span>
                      <span className="truncate text-sm font-medium">{transaction.merchant}</span>
                      <span className="text-right text-sm font-semibold">
                        {formatCurrency(getSpendingAmount(transaction))}
                      </span>
                    </label>
                  )
                })
              )}
            </div>

            <div className="flex items-center justify-between">
              <p className="text-sm text-muted-foreground">
                {selectedAssociationIds.length} selected
              </p>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setAssociateOpen(false)}
                  disabled={savingAssociations}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  disabled={savingAssociations}
                  onClick={async () => {
                    setSavingAssociations(true)
                    try {
                      await setTripTravelTransactions(tripId, selectedAssociationIds)
                      toast.success("Trip transactions updated")
                      setAssociateOpen(false)
                      await loadData()
                    } catch (error) {
                      console.error("Failed to update trip transactions:", error)
                      toast.error("Failed to update trip transactions")
                    } finally {
                      setSavingAssociations(false)
                    }
                  }}
                >
                  Save associations
                </Button>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </PageLayout>
  )
}
