'use server'

import { createServerSupabaseClient, requireUserId } from '@/ssr/client'
import type { InvestmentAccount } from '@/lib/investments/types'

export async function getInvestmentAccounts(): Promise<InvestmentAccount[]> {
  const userId = await requireUserId()
  const supabase = createServerSupabaseClient()

  const { data, error } = await supabase
    .from('account_types')
    .select('id, account_name, account_subtype')
    .eq('user_id', userId)
    .eq('account_type', 'Investments')
    .is('archived_at', null)
    .order('account_name', { ascending: true })

  if (error) throw error

  return (data ?? []).map((row) => ({
    id: String(row.id),
    account_name: row.account_name,
    account_subtype: row.account_subtype ?? '',
  }))
}

export async function assertInvestmentAccountOwnership(
  accountTypeId: string,
  userId: string,
): Promise<void> {
  const supabase = createServerSupabaseClient()

  const { data, error } = await supabase
    .from('account_types')
    .select('id')
    .eq('id', Number(accountTypeId))
    .eq('user_id', userId)
    .eq('account_type', 'Investments')
    .is('archived_at', null)
    .maybeSingle()

  if (error) throw error
  if (!data) {
    throw new Error('Investment account not found')
  }
}
