import 'server-only'

import type { createServerSupabaseClient } from '@/ssr/client'
import type { TripImportBatch, TripSharedEntry, TripSharedLedgerSummary } from './types'
import { parseLocalDate } from './utils'

export const MONEY_TOLERANCE = 0.005

interface TripSharedEntryRow {
  id: number
  user_id: string
  trip_id: number
  import_batch_id?: number | null
  transaction_id?: number | null
  source: 'import' | 'manual'
  entry_kind: 'expense' | 'payment'
  payment_direction?: 'received' | 'sent' | null
  date: string
  description: string
  splitwise_category: string
  grov_category: string
  total_cost: number
  currency: string
  self_net: number
  self_share: number
  payer_names: string[] | unknown
  participant_amounts: Record<string, number> | unknown
  raw_row?: Record<string, string> | null
  posting_status: 'posted' | 'ignored' | 'needs_review'
  created_at?: string | null
  updated_at?: string | null
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string')
}

function asNumberMap(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, amount]) => [
      key,
      Number(amount) || 0,
    ])
  )
}

export function mapEntry(row: TripSharedEntryRow): TripSharedEntry {
  return {
    id: String(row.id),
    user_id: row.user_id,
    trip_id: String(row.trip_id),
    import_batch_id: row.import_batch_id != null ? String(row.import_batch_id) : null,
    transaction_id: row.transaction_id != null ? String(row.transaction_id) : null,
    source: row.source,
    entry_kind: row.entry_kind,
    payment_direction: row.payment_direction ?? null,
    date: parseLocalDate(row.date),
    description: row.description,
    splitwise_category: row.splitwise_category,
    grov_category: row.grov_category,
    total_cost: Number(row.total_cost) || 0,
    currency: row.currency,
    self_net: Number(row.self_net) || 0,
    self_share: Number(row.self_share) || 0,
    payer_names: asStringArray(row.payer_names),
    participant_amounts: asNumberMap(row.participant_amounts),
    raw_row: row.raw_row ?? null,
    posting_status: row.posting_status,
    created_at: row.created_at ? new Date(row.created_at) : undefined,
    updated_at: row.updated_at ? new Date(row.updated_at) : undefined,
  }
}

function isMissingSharedLedgerTableError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const code = 'code' in error ? String((error as { code?: unknown }).code) : ''
  const message = 'message' in error ? String((error as { message?: unknown }).message) : ''
  return code === 'PGRST205' || message.includes('trip_shared_entries') || message.includes('trip_import_batches')
}

export async function readTripSharedLedger(
  supabase: ReturnType<typeof createServerSupabaseClient>,
  userId: string,
  tripId: number,
): Promise<{
  entries: TripSharedEntry[]
  batches: TripImportBatch[]
  summary: TripSharedLedgerSummary
}> {
  const [entriesResult, batchesResult] = await Promise.all([
    supabase
      .from('trip_shared_entries')
      .select('*')
      .eq('user_id', userId)
      .eq('trip_id', tripId)
      .order('date', { ascending: false })
      .order('created_at', { ascending: false }),
    supabase
      .from('trip_import_batches')
      .select('id, file_name, self_participant, currency, status, row_count')
      .eq('user_id', userId)
      .eq('trip_id', tripId)
      .order('created_at', { ascending: false }),
  ])

  if (entriesResult.error || batchesResult.error) {
    if (
      isMissingSharedLedgerTableError(entriesResult.error) ||
      isMissingSharedLedgerTableError(batchesResult.error)
    ) {
      return summarizeSharedLedger([], [])
    }
    throw entriesResult.error ?? batchesResult.error
  }

  const entries = ((entriesResult.data ?? []) as TripSharedEntryRow[]).map(mapEntry)
  const batches = (batchesResult.data ?? []).map(row => ({ ...row, id: String(row.id) }))
  return summarizeSharedLedger(entries, batches)
}

function summarizeSharedLedger(entries: TripSharedEntry[], batches: TripImportBatch[]) {
  const expenseEntries = entries.filter((entry) => entry.entry_kind === 'expense')
  const paymentEntries = entries.filter((entry) => entry.entry_kind === 'payment')
  const importedRows = entries.filter((entry) => entry.source === 'import').length
  const myTripSpend = expenseEntries.reduce((sum, entry) => sum + entry.self_share, 0)
  const paidByMe = expenseEntries
    .reduce((sum, entry) => sum + entry.self_share + entry.self_net, 0)
  const paidByOthersForMe = expenseEntries
    .filter((entry) => entry.self_net < -MONEY_TOLERANCE)
    .reduce((sum, entry) => sum + entry.self_share, 0)
  const reimbursements = paymentEntries.filter(entry => entry.payment_direction === 'received').reduce((sum, entry) => sum + entry.self_share, 0)
  const netBalance = entries.reduce((sum, entry) => sum + entry.self_net, 0)
  const firstCurrency = entries[0]?.currency ?? batches[0]?.currency ?? null

  return {
    entries,
    batches,
    summary: {
      importedRows,
      expenseRows: expenseEntries.length,
      paymentRows: paymentEntries.length,
      ignoredRows: entries.filter((entry) => entry.posting_status === 'ignored').length,
      myTripSpend,
      paidByMe,
      paidByOthersForMe,
      reimbursements,
      netBalance,
      settled: entries.length > 0 && Math.abs(netBalance) < MONEY_TOLERANCE,
      currency: firstCurrency,
    },
  }
}
