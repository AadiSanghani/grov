import type { SupabaseClient } from '@supabase/supabase-js'

const dashboardColumns = `
  *,
  source_account:account_types!transactions_account_type_id_fkey(account_name),
  destination_account:account_types!transactions_to_account_type_id_fkey(account_name)
`

/** Tie breakers keep same-day activity deterministic on both dashboard and account pages. */
export function recentTransactionsQuery(
  supabase: SupabaseClient,
  userId: string,
  accountId?: string | number,
  limit = 10,
) {
  const query = supabase.from('transactions').select(accountId == null ? dashboardColumns : '*').eq('user_id', userId)
  if (accountId != null) {
    const account = Number(accountId)
    if (!Number.isSafeInteger(account) || account <= 0) throw new Error('Invalid account id')
    query.or(`account_type_id.eq.${account},to_account_type_id.eq.${account}`)
  } else {
    query.eq('source_account.user_id', userId).is('source_account.archived_at', null)
      .eq('destination_account.user_id', userId).is('destination_account.archived_at', null)
  }
  return query
    .order('date', { ascending: false, nullsFirst: false })
    .order('created_at', { ascending: false, nullsFirst: false })
    .order('id', { ascending: false })
    .limit(limit)
}
