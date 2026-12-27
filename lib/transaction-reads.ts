import type { CashFlowTransaction, PayrollDeduction } from './types'
import type { SupabaseClient } from '@supabase/supabase-js'

/** Fixed dashboard bound; tie breakers keep same-day activity deterministic. */
export function recentTransactionsQuery(supabase: SupabaseClient, userId: string) {
  return supabase.from('transactions').select('*').eq('user_id', userId)
    .order('date', { ascending: false, nullsFirst: false })
    .order('created_at', { ascending: false, nullsFirst: false })
    .order('id', { ascending: false })
    .limit(10)
}

export interface TransactionRow {
  id?: string | number
  user_id?: string
  transaction_type: 'outgoing' | 'incoming' | 'transfer'
  incoming_subtype?: 'income' | 'reimbursement' | null
  amount: number
  merchant: string
  date: string
  account_type_id: string | number | null
  category: string
  notes?: string | null
  spending_amount?: number | null
  to_account_type_id?: string | number | null
  affects_balance?: boolean | null
  trip_id?: string | number | null
  trip_entry_id?: string | number | null
  source_type?: string | null
  created_at?: string | null
  updated_at?: string | null
}

type CashFlowDeduction = PayrollDeduction & { id: number }
type CashFlowRow = TransactionRow & {
  id: number
  deductions: CashFlowDeduction[] | null
  deduction_count: { count: number }[]
}

export async function readCashFlowTransactions<T extends CashFlowTransaction>(
  supabase: SupabaseClient,
  userId: string,
  startDate: string,
  endDate: string,
  mapRow: (row: TransactionRow) => T,
): Promise<T[]> {
  const deductionFields = 'id,label,amount,target_account_id'
  const transactions: T[] = []
  let remaining: number | undefined
  let after: CashFlowRow | undefined
  while (true) {
    let query = supabase.from('transactions')
      .select(`*, deductions:payroll_deductions(${deductionFields}), deduction_count:payroll_deductions(count)`, { count: 'exact' })
      .eq('user_id', userId)
      .eq('deductions.user_id', userId)
      .eq('deduction_count.user_id', userId)
      .gte('date', startDate).lte('date', endDate)
      .order('date', { ascending: false }).order('id')
      .order('id', { referencedTable: 'deductions' })
    if (after) query = query.or(`date.lt.${after.date},and(date.eq.${after.date},id.gt.${after.id})`)
    const { data, error, count } = await query.returns<CashFlowRow[]>()
    if (error) throw error
    if (!data || count === null) throw new Error('Missing cash flow transaction page')

    if ((remaining !== undefined && count !== remaining) || data.length > count) {
      throw new Error('Incomplete cash flow transactions')
    }

    for (const row of data) {
      const transaction = mapRow(row)
      if (row.transaction_type === 'incoming') {
        const deductions = row.deductions ?? []
        const expected = row.deduction_count[0]?.count
        if (!Number.isInteger(expected)) throw new Error('Missing cash flow deduction count')
        // PostgREST also caps each embedded array, independently of the parent page.
        while (deductions.length < expected) {
          const last = deductions.at(-1)
          if (!last) throw new Error('Missing cash flow deductions')
          const next = await supabase.from('payroll_deductions').select(deductionFields)
            .eq('user_id', userId).eq('transaction_id', row.id)
            .gt('id', last.id).order('id').limit(expected - deductions.length)
          if (next.error) throw next.error
          if (!next.data?.length) throw new Error('Incomplete cash flow deductions')
          deductions.push(...next.data)
        }
        if (deductions.length !== expected) throw new Error('Incomplete cash flow deductions')
        transaction.deductions = deductions
      }
      transactions.push(transaction)
    }
    remaining = count - data.length
    if (remaining === 0) return transactions
    after = data.at(-1)
    if (!after) throw new Error('Incomplete cash flow transactions')
  }
}
