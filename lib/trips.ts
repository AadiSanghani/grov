'use server'

import { auth } from '@clerk/nextjs/server'
import { createServerSupabaseClient } from '@/ssr/client'
import { ensureTripOwnership, toNumericTripId } from './trip-access'
import { readTripSharedLedger } from './trip-shared-ledger-read'
import { readPages } from './read-pages'
import {
  type Transaction,
  type Trip,
  type TripMetrics,
  type TripStatus,
  type TripSummaryMetrics,
  type TripWithMetrics,
} from './types'
import { categoryNameToValue, getSpendingAmount, parseLocalDate, toDateOnlyString } from './utils'

interface TripRow {
  id: number
  user_id: string
  name: string
  start_date: string | null
  end_date: string | null
  created_at?: string | null
  updated_at?: string | null
}

interface TripListSummaryRow extends TripRow {
  total_spend: number
  transaction_count: number
  largest_expense: number
  days: number
}

interface TripTransactionLinkRow {
  trip_id: number
  transaction_id: number
}

interface TransactionRow {
  id: number
  user_id?: string
  transaction_type: 'outgoing' | 'incoming' | 'transfer'
  incoming_subtype?: 'income' | 'reimbursement' | null
  amount: number
  merchant: string
  date: string
  account_type_id: number | null
  category: string
  notes?: string | null
  spending_amount?: number | null
  to_account_type_id?: number | null
  created_at?: string | null
  updated_at?: string | null
}

interface TripInput {
  name: string
  start_date?: Date | string | null
  end_date?: Date | string | null
}

interface TripTravelCandidate {
  transaction: Transaction
  associated: boolean
}

const DAY_IN_MS = 24 * 60 * 60 * 1000

function getStatusFromDateRange(
  startDate: string | null | undefined,
  endDate: string | null | undefined
): TripStatus {
  const today = toDateOnlyString(new Date())
  if (startDate && startDate > today) {
    return 'planned'
  }
  if (endDate && endDate < today) {
    return 'completed'
  }
  return 'active'
}

function parseTripRow(row: TripRow): Trip {
  return {
    id: String(row.id),
    user_id: row.user_id,
    name: row.name,
    start_date: row.start_date ? parseLocalDate(row.start_date) : null,
    end_date: row.end_date ? parseLocalDate(row.end_date) : null,
    status: getStatusFromDateRange(row.start_date, row.end_date),
    created_at: row.created_at ? new Date(row.created_at) : undefined,
    updated_at: row.updated_at ? new Date(row.updated_at) : undefined,
  }
}

function mapTransactionRow(row: TransactionRow): Transaction {
  return {
    id: String(row.id),
    user_id: row.user_id,
    transaction_type: row.transaction_type,
    incoming_subtype: row.incoming_subtype ?? null,
    amount: Number(row.amount) || 0,
    merchant: row.merchant ?? '',
    date: parseLocalDate(row.date),
    account_type_id: row.account_type_id != null ? String(row.account_type_id) : null,
    category: row.category ?? '',
    notes: row.notes ?? undefined,
    spending_amount: row.spending_amount != null ? Number(row.spending_amount) : null,
    to_account_type_id: row.to_account_type_id != null ? String(row.to_account_type_id) : null,
    created_at: row.created_at ? new Date(row.created_at) : undefined,
    updated_at: row.updated_at ? new Date(row.updated_at) : undefined,
  }
}

function isTravelCategory(category: string | null | undefined): boolean {
  return categoryNameToValue(category ?? '') === 'travel'
}

function toDateOnlyOrNull(input?: Date | string | null): string | null {
  if (input == null) return null
  return toDateOnlyString(input)
}

function validateDateRange(startDate: string | null, endDate: string | null): void {
  if (startDate && endDate && startDate > endDate) {
    throw new Error('Trip start date cannot be after end date')
  }
}

function getDayCountFromRange(startDate: string | null, endDate: string | null): number {
  if (!startDate || !endDate) return 0
  const [sYear, sMonth, sDay] = startDate.split('-').map(Number)
  const [eYear, eMonth, eDay] = endDate.split('-').map(Number)
  const startMs = Date.UTC(sYear, sMonth - 1, sDay)
  const endMs = Date.UTC(eYear, eMonth - 1, eDay)
  return Math.max(1, Math.floor((endMs - startMs) / DAY_IN_MS) + 1)
}

function calculateAveragePerDay(
  trip: Pick<Trip, 'start_date' | 'end_date'>,
  transactions: Transaction[],
  totalSpend: number
): number {
  if (totalSpend === 0) return 0

  const startDate = trip.start_date ? toDateOnlyString(trip.start_date) : null
  const endDate = trip.end_date ? toDateOnlyString(trip.end_date) : null

  const rangeDays = getDayCountFromRange(startDate, endDate)
  if (rangeDays > 0) {
    return totalSpend / rangeDays
  }

  const uniqueDays = new Set(
    transactions.map((tx) => toDateOnlyString(tx.date))
  )

  return totalSpend / Math.max(1, uniqueDays.size)
}

function buildSummaryMetrics(
  trip: Pick<Trip, 'start_date' | 'end_date'>,
  transactions: Transaction[]
): TripSummaryMetrics {
  const outgoing = transactions.filter((tx) => tx.transaction_type === 'outgoing')

  let totalSpend = 0
  let largestExpense = 0
  for (const tx of outgoing) {
    const spend = getSpendingAmount(tx)
    totalSpend += spend
    if (spend > largestExpense) largestExpense = spend
  }

  return {
    totalSpend,
    transactionCount: outgoing.length,
    avgPerDay: calculateAveragePerDay(trip, outgoing, totalSpend),
    largestExpense,
  }
}

async function getTripLinkRows(
  supabase: ReturnType<typeof createServerSupabaseClient>,
  userId: string,
  tripId?: number
): Promise<TripTransactionLinkRow[]> {
  let query = supabase
    .from('trip_transactions')
    .select('trip_id, transaction_id')
    .eq('user_id', userId)
  if (tripId !== undefined) query = query.eq('trip_id', tripId)

  const { data, error } = await query
  if (error) throw error
  return (data ?? []) as TripTransactionLinkRow[]
}

function classifyTripLinks(links: TripTransactionLinkRow[], tripId: number) {
  const currentTripIds = new Set<number>()
  const otherTripIds = new Set<number>()
  for (const link of links) {
    const ids = link.trip_id === tripId ? currentTripIds : otherTripIds
    ids.add(link.transaction_id)
  }
  return { currentTripIds, otherTripIds }
}

export async function getTripById(tripId: string | number): Promise<Trip> {
  const supabase = createServerSupabaseClient()
  const { userId } = await auth()
  if (!userId) throw new Error('User not authenticated')

  return readOwnedTrip(supabase, userId, toNumericTripId(tripId))
}

async function readOwnedTrip(
  supabase: ReturnType<typeof createServerSupabaseClient>,
  userId: string,
  numericTripId: number,
): Promise<Trip> {
  const { data, error } = await supabase
    .from('trips')
    .select('*')
    .eq('id', numericTripId)
    .eq('user_id', userId)
    .single()

  if (error || !data) throw new Error('Trip not found')
  return parseTripRow(data as TripRow)
}

export async function createTrip(input: TripInput): Promise<Trip> {
  const supabase = createServerSupabaseClient()
  const { userId } = await auth()
  if (!userId) throw new Error('User not authenticated')

  const name = input.name.trim()
  if (!name) {
    throw new Error('Trip name is required')
  }

  const startDate = toDateOnlyOrNull(input.start_date)
  const endDate = toDateOnlyOrNull(input.end_date)
  validateDateRange(startDate, endDate)

  const { data, error } = await supabase
    .from('trips')
    .insert({
      user_id: userId,
      name,
      start_date: startDate,
      end_date: endDate,
    })
    .select('*')
    .single()

  if (error || !data) throw error ?? new Error('Failed to create trip')
  return parseTripRow(data as TripRow)
}

export async function updateTrip(
  tripId: string | number,
  input: Partial<TripInput>
): Promise<Trip> {
  const supabase = createServerSupabaseClient()
  const { userId } = await auth()
  if (!userId) throw new Error('User not authenticated')

  const numericTripId = toNumericTripId(tripId)

  const current = await getTripById(numericTripId)
  const nextName = input.name !== undefined ? input.name.trim() : current.name
  if (!nextName) {
    throw new Error('Trip name is required')
  }

  const nextStartDate =
    input.start_date !== undefined
      ? toDateOnlyOrNull(input.start_date)
      : (current.start_date ? toDateOnlyString(current.start_date) : null)
  const nextEndDate =
    input.end_date !== undefined
      ? toDateOnlyOrNull(input.end_date)
      : (current.end_date ? toDateOnlyString(current.end_date) : null)

  validateDateRange(nextStartDate, nextEndDate)

  const { data, error } = await supabase
    .from('trips')
    .update({
      name: nextName,
      start_date: nextStartDate,
      end_date: nextEndDate,
      updated_at: new Date().toISOString(),
    })
    .eq('id', numericTripId)
    .eq('user_id', userId)
    .select('*')
    .single()

  if (error || !data) throw error ?? new Error('Failed to update trip')
  return parseTripRow(data as TripRow)
}

export async function deleteTrip(tripId: string | number): Promise<void> {
  const supabase = createServerSupabaseClient()
  const { userId } = await auth()
  if (!userId) throw new Error('User not authenticated')

  const numericTripId = toNumericTripId(tripId)
  const { error } = await supabase
    .from('trips')
    .delete()
    .eq('id', numericTripId)
    .eq('user_id', userId)

  if (error) throw error
}

interface TripTransactionRow {
  id: number
  transactions: TransactionRow | null
}

async function readLinkedTransactions(
  supabase: ReturnType<typeof createServerSupabaseClient>,
  userId: string,
  tripId: number,
) {
  const transactions: Transaction[] = []

  const pages = readPages<TripTransactionRow>((after, limit) => {
    let query = supabase
      .from('trip_transactions')
      .select('id, transactions!trip_transactions_transaction_id_fkey(*)', after ? {} : { count: 'exact' })
      .eq('user_id', userId)
      .eq('transactions.user_id', userId)
      .eq('trip_id', tripId)
      .order('id')
      .limit(limit)
    if (after) query = query.gt('id', after.id)
    return query.overrideTypes<TripTransactionRow[], { merge: false }>()
  }, 1000)

  for await (const links of pages) {
    for (const link of links) {
      if (!link.transactions) continue
      transactions.push(mapTransactionRow(link.transactions))
    }
  }
  return transactions
}

function isTripDate(value: string | null): boolean {
  if (value === null) return true
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(value)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export async function getTripsWithMetrics(): Promise<TripWithMetrics[]> {
  const supabase = createServerSupabaseClient()
  const { userId } = await auth()
  if (!userId) throw new Error('User not authenticated')

  // Count the single SQL result, including when its JSON array is empty. The SDK
  // normalizes a 404 with an array body to a successful [] without a count.
  const { data, error, count } = await supabase.rpc('get_trip_list_summaries', {}, { count: 'exact' })
  if (error) throw error
  if (count !== 1 || !Array.isArray(data)) throw new Error('Invalid trip summaries')

  const ids = new Set<number>()
  return (data as TripListSummaryRow[]).map((row) => {
    if (!row || row.user_id !== userId || !Number.isSafeInteger(row.id) || ids.has(row.id)
      || typeof row.name !== 'string' || !row.name.trim()
      || !isTripDate(row.start_date) || !isTripDate(row.end_date)
      || ![row.created_at, row.updated_at].every(value =>
        value === null || (typeof value === 'string' && Number.isFinite(Date.parse(value))))
      || !Number.isFinite(row.total_spend) || !Number.isFinite(row.largest_expense) || row.largest_expense < 0
      || !Number.isSafeInteger(row.transaction_count) || row.transaction_count < 0
      || !Number.isSafeInteger(row.days) || row.days < 0) {
      throw new Error('Invalid trip summaries')
    }
    ids.add(row.id)
    return {
      ...parseTripRow(row),
      metrics: {
        totalSpend: row.total_spend,
        transactionCount: row.transaction_count,
        largestExpense: row.largest_expense,
        avgPerDay: row.total_spend / Math.max(1, row.days),
      },
    }
  })
}

async function startTripDetailRead(tripId: string | number) {
  const supabase = createServerSupabaseClient()
  const { userId } = await auth()
  if (!userId) throw new Error('User not authenticated')
  const id = toNumericTripId(tripId)

  const ownedTrip = readOwnedTrip(supabase, userId, id)
  const detail = Promise.all([
    ownedTrip,
    readLinkedTransactions(supabase, userId, id),
  ]).then(([trip, transactions]) => {
    transactions.sort((a, b) => b.date.getTime() - a.date.getTime() || Number(a.id) - Number(b.id))
    return { trip, transactions, metrics: buildTripMetrics(trip, transactions) }
  })

  return {
    detail,
    readSharedLedger: () => ownedTrip.then(() => readTripSharedLedger(supabase, userId, id)),
  }
}

export async function getTripDetail(tripId: string | number) {
  return (await startTripDetailRead(tripId)).detail
}

export async function getTripDetailPageData(tripId: string | number) {
  const { detail, readSharedLedger } = await startTripDetailRead(tripId)
  const [tripDetail, sharedLedger] = await Promise.all([detail, readSharedLedger()])
  return { ...tripDetail, sharedLedger }
}

function buildTripMetrics(trip: Trip, transactions: Transaction[]): TripMetrics {
  const summary = buildSummaryMetrics(trip, transactions)

  const outgoing = transactions.filter((tx) => tx.transaction_type === 'outgoing')

  const categoryTotals = new Map<string, number>()
  const dailyTotals = new Map<string, number>()

  for (const tx of outgoing) {
    const spend = getSpendingAmount(tx)
    const category = tx.category || 'other'
    const isoDate = toDateOnlyString(tx.date)

    categoryTotals.set(category, (categoryTotals.get(category) ?? 0) + spend)
    dailyTotals.set(isoDate, (dailyTotals.get(isoDate) ?? 0) + spend)
  }

  const topCategories = Array.from(categoryTotals.entries())
    .map(([category, amount]) => ({ category, amount }))
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 5)

  const dailySpend = Array.from(dailyTotals.entries())
    .map(([date, amount]) => ({ date, amount }))
    .sort((a, b) => a.date.localeCompare(b.date))

  return {
    ...summary,
    topCategories,
    dailySpend,
  }
}

export async function getTravelTransactionsForTrip(
  tripId: string | number
): Promise<TripTravelCandidate[]> {
  const supabase = createServerSupabaseClient()
  const { userId } = await auth()
  if (!userId) throw new Error('User not authenticated')

  const numericTripId = toNumericTripId(tripId)
  await ensureTripOwnership(supabase, userId, numericTripId)

  const [allLinks, outgoingTxs] = await Promise.all([
    getTripLinkRows(supabase, userId),
    (async () => {
      const { data, error } = await supabase
        .from('transactions')
        .select('*')
        .eq('user_id', userId)
        .eq('transaction_type', 'outgoing')
        .order('date', { ascending: false })

      if (error) throw error
      return ((data ?? []) as TransactionRow[]).map(mapTransactionRow)
    })(),
  ])

  const { currentTripIds, otherTripIds } = classifyTripLinks(allLinks, numericTripId)

  return outgoingTxs
    .filter((tx) => {
      if (!isTravelCategory(tx.category)) return false
      return !tx.id || currentTripIds.has(Number(tx.id)) || !otherTripIds.has(Number(tx.id))
    })
    .map((tx) => ({
      transaction: tx,
      associated: tx.id ? currentTripIds.has(Number(tx.id)) : false,
    }))
}

export async function setTripTravelTransactions(
  tripId: string | number,
  transactionIds: string[]
): Promise<{ linked: number; unlinked: number }> {
  const supabase = createServerSupabaseClient()
  const { userId } = await auth()
  if (!userId) throw new Error('User not authenticated')

  const numericTripId = toNumericTripId(tripId)
  await ensureTripOwnership(supabase, userId, numericTripId)

  const requestedIds = Array.from(
    new Set(
      transactionIds
        .map((id) => Number(id))
        .filter((id) => Number.isInteger(id) && id > 0)
    )
  )

  let allowedIds: number[] = []
  if (requestedIds.length > 0) {
    const { data: eligibleRows, error: eligibleError } = await supabase
      .from('transactions')
      .select('id, category')
      .eq('user_id', userId)
      .eq('transaction_type', 'outgoing')
      .in('id', requestedIds)

    if (eligibleError) throw eligibleError

    const { data: existingLinks, error: linksError } = await supabase
      .from('trip_transactions')
      .select('trip_id, transaction_id')
      .eq('user_id', userId)
      .in('transaction_id', requestedIds)

    if (linksError) throw linksError

    const linkRows = (existingLinks ?? []) as TripTransactionLinkRow[]
    const { currentTripIds, otherTripIds } = classifyTripLinks(linkRows, numericTripId)

    allowedIds = (eligibleRows ?? [])
      .filter((row) => isTravelCategory(row.category))
      .filter((row) => {
        const id = Number(row.id)
        return currentTripIds.has(id) || !otherTripIds.has(id)
      })
      .map((row) => Number(row.id))
  }

  const currentLinks = await getTripLinkRows(supabase, userId, numericTripId)
  const currentIds = currentLinks.map((link) => link.transaction_id)

  const desiredSet = new Set(allowedIds)
  const currentSet = new Set(currentIds)

  const toAdd = allowedIds.filter((id) => !currentSet.has(id))
  const toRemove = currentIds.filter((id) => !desiredSet.has(id))

  if (toAdd.length > 0) {
    const { error } = await supabase
      .from('trip_transactions')
      .upsert(
        toAdd.map((transactionId) => ({
          user_id: userId,
          trip_id: numericTripId,
          transaction_id: transactionId,
        })),
        { onConflict: 'trip_id,transaction_id' }
      )

    if (error) throw error
  }

  if (toRemove.length > 0) {
    const { error } = await supabase
      .from('trip_transactions')
      .delete()
      .eq('user_id', userId)
      .eq('trip_id', numericTripId)
      .in('transaction_id', toRemove)

    if (error) throw error
  }

  return {
    linked: toAdd.length,
    unlinked: toRemove.length,
  }
}
