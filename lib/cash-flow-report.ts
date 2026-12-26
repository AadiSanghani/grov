'use server'

import { auth } from '@clerk/nextjs/server'
import { createServerSupabaseClient } from '@/ssr/client'
import { buildSankeyData } from './cash-flow-graph'
import { summarizeReport, toReportAccountMap } from './report-summary'
import { getCashFlowTransactions } from './transactions'

async function getReportAccounts() {
  const { userId } = await auth()
  if (!userId) throw new Error('User not authenticated')

  const supabase = createServerSupabaseClient()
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

export async function getCashFlowReport(startDate: string, endDate: string) {
  const [transactions, accounts] = await Promise.all([
    getCashFlowTransactions(startDate, endDate),
    getReportAccounts(),
  ])
  const accountMap = toReportAccountMap(accounts)
  return {
    summary: summarizeReport(transactions, accountMap),
    graph: buildSankeyData(transactions, accountMap),
  }
}
