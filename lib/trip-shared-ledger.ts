'use server'

import { auth } from '@clerk/nextjs/server'
import { createServerSupabaseClient } from '@/ssr/client'
import { ensureTripOwnership, toNumericTripId } from './trip-access'
import type { TripImportDraftTransaction } from './types'
import { createTransaction } from './transactions'
import { toDateOnlyString } from './utils'
import { parseTripCsv } from './splitwise'
import { buildImportRows } from './trip-import-drafts'
import { mapEntry, MONEY_TOLERANCE, readTripSharedLedger } from './trip-shared-ledger-read'

export interface ImportTripCsvInput {
  tripId: string
  fileName: string
  csvText: string
  selfParticipant: string
  categoryMap: Record<string, string>
  draftTransactions: TripImportDraftTransaction[]
}

export interface CreateManualSharedExpenseInput {
  tripId: string
  date: Date | string
  description: string
  paidBy: 'me' | 'friend'
  totalCost: number
  myShare: number
  currency: string
  grovCategory: string
  accountId?: string | null
  notes?: string
}

async function linkTripTransaction(
  supabase: ReturnType<typeof createServerSupabaseClient>,
  userId: string,
  tripId: number,
  transactionId: string | number | undefined
) {
  if (transactionId == null) return
  const { error } = await supabase
    .from('trip_transactions')
    .upsert(
      {
        user_id: userId,
        trip_id: tripId,
        transaction_id: Number(transactionId),
      },
      { onConflict: 'trip_id,transaction_id' }
    )
  if (error) throw error
}

export async function importTripCsv(input: ImportTripCsvInput) {
  const supabase = createServerSupabaseClient()
  const { userId } = await auth()
  if (!userId) throw new Error('User not authenticated')
  const tripId = toNumericTripId(input.tripId)
  const parsed = parseTripCsv(input.csvText, {
    selfParticipant: input.selfParticipant,
    categoryMap: input.categoryMap,
  })
  const rows = buildImportRows(parsed, input.draftTransactions)
  const { data, error } = await supabase.rpc('import_trip_csv', {
    p_trip: tripId, p_file: input.fileName, p_self: input.selfParticipant, p_rows: rows,
  })
  if (error) throw new Error(error.message)
  return Number(data)
}

export async function createManualSharedExpense(input: CreateManualSharedExpenseInput) {
  const supabase = createServerSupabaseClient()
  const { userId } = await auth()
  if (!userId) throw new Error('User not authenticated')

  const tripId = toNumericTripId(input.tripId)
  await ensureTripOwnership(supabase, userId, tripId)

  if (input.myShare < 0 || input.totalCost <= 0 || input.myShare > input.totalCost) {
    throw new Error('Amounts are invalid')
  }
  if (input.paidBy === 'me' && !input.accountId) {
    throw new Error('Account is required when you paid')
  }

  const date = toDateOnlyString(input.date)
  const paidByMe = input.paidBy === 'me'
  const selfNet = paidByMe ? input.totalCost - input.myShare : -input.myShare

  const { data: entry, error } = await supabase
    .from('trip_shared_entries')
    .insert({
      user_id: userId,
      trip_id: tripId,
      source: 'manual',
      entry_kind: 'expense',
      date,
      description: input.description.trim(),
      splitwise_category: 'Manual',
      grov_category: input.grovCategory,
      total_cost: input.totalCost,
      currency: input.currency || 'CAD',
      self_net: selfNet,
      self_share: input.myShare,
      payer_names: paidByMe ? ['Me'] : ['Friend'],
      participant_amounts: { Me: selfNet },
      posting_status: paidByMe || input.myShare > MONEY_TOLERANCE ? 'posted' : 'ignored',
    })
    .select('*')
    .single()

  if (error || !entry) throw error ?? new Error('Failed to create shared expense')

  if (paidByMe || input.myShare > MONEY_TOLERANCE) {
    const transaction = await createTransaction({
      transaction_type: 'outgoing',
      amount: paidByMe ? input.totalCost : input.myShare,
      merchant: input.description.trim(),
      date,
      account_type_id: paidByMe ? input.accountId ?? null : null,
      category: input.grovCategory,
      notes: input.notes || 'Manual trip shared expense',
      spending_amount: input.myShare,
      affects_balance: paidByMe,
      trip_id: String(tripId),
      trip_entry_id: String(entry.id),
      source_type: 'trip_shared_expense',
    })

    await supabase
      .from('trip_shared_entries')
      .update({ transaction_id: Number(transaction.id), updated_at: new Date().toISOString() })
      .eq('id', entry.id)
      .eq('user_id', userId)

    await linkTripTransaction(supabase, userId, tripId, transaction.id)
  }

  return mapEntry(entry)
}

export async function getTripSharedLedger(tripIdInput: string | number) {
  const supabase = createServerSupabaseClient()
  const { userId } = await auth()
  if (!userId) throw new Error('User not authenticated')

  const tripId = toNumericTripId(tripIdInput)
  await ensureTripOwnership(supabase, userId, tripId)

  return readTripSharedLedger(supabase, userId, tripId)
}
