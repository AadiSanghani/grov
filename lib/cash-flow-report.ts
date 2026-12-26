'use server'

import { auth } from '@clerk/nextjs/server'
import { createServerSupabaseClient } from '@/ssr/client'
import { buildSankeyData } from './cash-flow-graph'
import { summarizeReport, toReportAccountMap } from './report-summary'
import { readCashFlowTransactions, type TransactionRow } from './transaction-reads'
import type { CashFlowTransaction } from './types'

async function getReportAccounts(supabase: ReturnType<typeof createServerSupabaseClient>, userId: string) {
  const accounts = []
  let after: number | undefined
  let remaining: number | undefined
  while (true) {
    // Archived accounts still classify historical transfers and deduction destinations.
    let query = supabase.from('account_types')
      .select('id,account_name,account_type,account_subtype,category', { count: 'exact' })
      .eq('user_id', userId).order('id')
    if (after !== undefined) query = query.gt('id', after)
    const { data, count, error } = await query
    if (error) throw error
    if (!data || count === null || (remaining !== undefined && remaining !== count) || data.length > count) {
      throw new Error('Incomplete cash flow account page')
    }
    accounts.push(...data)
    remaining = count - data.length
    if (remaining === 0) return accounts
    const next = data.at(-1)?.id
    if (next == null || (after !== undefined && next <= after)) throw new Error('Incomplete cash flow accounts')
    after = next
  }
}

// The reducers never read ledger dates, private notes or tracking metadata.
function toCashFlowTransaction(row: TransactionRow): CashFlowTransaction {
  return {
    id: row.id != null ? String(row.id) : undefined,
    transaction_type: row.transaction_type,
    incoming_subtype: row.incoming_subtype ?? null,
    amount: Number(row.amount),
    merchant: row.merchant,
    category: row.category,
    account_type_id: row.account_type_id != null ? String(row.account_type_id) : null,
    to_account_type_id: row.to_account_type_id != null ? String(row.to_account_type_id) : undefined,
    spending_amount: row.spending_amount ?? null,
    affects_balance: row.affects_balance ?? true,
  }
}

export async function getCashFlowReport(startDate: string, endDate: string) {
  const { userId } = await auth()
  if (!userId) throw new Error('User not authenticated')
  const supabase = createServerSupabaseClient()
  const [transactions, accounts] = await Promise.all([
    readCashFlowTransactions(supabase, userId, startDate, endDate, toCashFlowTransaction),
    getReportAccounts(supabase, userId),
  ])
  const accountMap = toReportAccountMap(accounts)
  return {
    summary: summarizeReport(transactions, accountMap),
    graph: buildSankeyData(transactions, accountMap),
  }
}
