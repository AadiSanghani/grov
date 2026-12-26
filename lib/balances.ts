'use server'

import { createNetWorthSweep, type BalanceHistoryRow } from './net-worth-history'
import { readPages } from './read-pages'
import { createServerSupabaseClient } from '@/ssr/client'
import { auth } from '@clerk/nextjs/server'
import { eachDayOfInterval, eachMonthOfInterval, endOfMonth, format } from 'date-fns'
import { AccountGrowthDataPoint, DailyBalance, NetWorthDataPoint } from './types'
import { getAccountById } from './accounts'
import { calculateBalanceDelta, getCategoryFromAccountType, toLocalDateString } from './utils'

/**
 * Ripple forward: update all balances from a given date forward.
 * This efficiently updates all affected daily balance records with a single query.
 */
export async function rippleForwardBalances(
  accountId: number,
  fromDate: string,  // YYYY-MM-DD
  delta: number
): Promise<void> {
  const supabase = createServerSupabaseClient()
  const { userId } = await auth()
  
  if (!userId) {
    throw new Error('User not authenticated')
  }

  // Update all daily balances from the given date forward
  const { error } = await supabase.rpc('ripple_forward_balances', {
    p_account_id: accountId,
    p_from_date: fromDate,
    p_delta: delta,
    p_user_id: userId
  })

  // If RPC doesn't exist, fall back to direct update
  if (error && error.code === 'PGRST202') {
    // Direct update approach
    const { error: updateError } = await supabase
      .from('account_daily_balances')
      .update({ 
        balance_amount: supabase.rpc('add_to_balance', { delta }),
        updated_at: new Date().toISOString()
      })
      .eq('account_id', accountId)
      .gte('date', fromDate)

    // If that also fails, do it manually with a select + update
    if (updateError) {
      // Get all affected records
      const { data: records, error: selectError } = await supabase
        .from('account_daily_balances')
        .select('id, balance_amount')
        .eq('account_id', accountId)
        .gte('date', fromDate)
      
      if (selectError) throw selectError
      
      // Update each record
      for (const record of records || []) {
        await supabase
          .from('account_daily_balances')
          .update({ 
            balance_amount: Number(record.balance_amount) + delta,
            updated_at: new Date().toISOString()
          })
          .eq('id', record.id)
      }
    }
  } else if (error) {
    throw error
  }
}

/**
 * Ensure a daily balance record exists for a given account and date.
 * If it doesn't exist, creates one with the previous day's balance.
 * If no previous balance exists, starts from $0 (account didn't exist yet at that date).
 */
export async function ensureDailyBalance(
  accountId: number,
  date: string,  // YYYY-MM-DD
  userId: string
): Promise<DailyBalance> {
  const supabase = createServerSupabaseClient()
  
  // Check if record already exists
  const { data: existing, error: selectError } = await supabase
    .from('account_daily_balances')
    .select('*')
    .eq('account_id', accountId)
    .eq('date', date)
    .single()
  
  if (existing) {
    return existing as DailyBalance
  }
  
  // Get the most recent balance before this date
  const { data: previousBalance } = await supabase
    .from('account_daily_balances')
    .select('balance_amount')
    .eq('account_id', accountId)
    .lt('date', date)
    .order('date', { ascending: false })
    .limit(1)
    .single()
  
  // Use previous balance if exists, otherwise start from $0
  // Starting from $0 means the account "didn't exist" at this date,
  // so any transactions will create negative balances if outgoing
  let initialBalance = 0
  
  if (previousBalance) {
    initialBalance = Number(previousBalance.balance_amount)
  }
  // If no previous balance, initialBalance stays at 0
  
  // Create the new record
  const { data: newRecord, error: insertError } = await supabase
    .from('account_daily_balances')
    .insert({
      user_id: userId,
      account_id: accountId,
      date,
      balance_amount: initialBalance
    })
    .select()
    .single()
  
  if (insertError) throw insertError
  
  return newRecord as DailyBalance
}

/**
 * Record a transaction's effect on daily balances.
 * Creates/updates the daily balance for the transaction date and ripples forward.
 */
export async function recordTransactionBalance(
  accountId: number,
  transactionDate: string,  // YYYY-MM-DD
  transactionType: 'outgoing' | 'incoming',
  amount: number,
  accountCategory: 'asset' | 'liability'
): Promise<void> {
  const supabase = createServerSupabaseClient()
  const { userId } = await auth()
  
  if (!userId) {
    throw new Error('User not authenticated')
  }
  
  // Calculate the delta
  const delta = calculateBalanceDelta(transactionType, amount, accountCategory)
  
  // Ensure a daily balance record exists for this date
  await ensureDailyBalance(accountId, transactionDate, userId)
  
  // Ripple the change forward
  await rippleForwardBalances(accountId, transactionDate, delta)
}

/**
 * Reverse a transaction's effect (for updates/deletes).
 */
export async function reverseTransactionBalance(
  accountId: number,
  transactionDate: string,  // YYYY-MM-DD
  transactionType: 'outgoing' | 'incoming',
  amount: number,
  accountCategory: 'asset' | 'liability'
): Promise<void> {
  const { userId } = await auth()
  
  if (!userId) {
    throw new Error('User not authenticated')
  }
  
  // Calculate the reverse delta (negate the original delta)
  const delta = -calculateBalanceDelta(transactionType, amount, accountCategory)
  
  // Ripple the reversal forward
  await rippleForwardBalances(accountId, transactionDate, delta)
}

/**
 * Get net worth history for a date range.
 * For each date with data, calculates net worth using the most recent balance
 * for each account on or before that date.
 */
export async function getNetWorthHistory(
  startDate: string,
  endDate: string,
  granularity: 'daily' | 'monthly' = 'daily'
): Promise<NetWorthDataPoint[]> {
  const supabase = createServerSupabaseClient()
  const { userId } = await auth()
  
  if (!userId) {
    throw new Error('User not authenticated')
  }
  
  // Include archived accounts: their historical balances still contribute.
  const accounts: Array<{ id: number; category: string }> = []
  for await (const page of readPages<{ id: number; category: string }>((after, limit) => {
    const query = supabase.from('account_types').select('id, category')
      .eq('user_id', userId).order('id', { ascending: true }).limit(limit)
    return after ? query.gt('id', after.id) : query
  })) {
    accounts.push(...page)
  }

  const sweep = createNetWorthSweep(accounts, startDate, endDate, granularity)
  // Process bounded pages on the server; only chart points reach the browser.
  // account_id + date is unique, including when a date crosses a page boundary.
  for await (const page of readPages<BalanceHistoryRow>((after, limit) => {
    const query = supabase.from('account_daily_balances').select('date, balance_amount, account_id')
      .eq('user_id', userId).lte('date', endDate)
      .order('date', { ascending: true }).order('account_id', { ascending: true }).limit(limit)
    return after
      ? query.or(`date.gt.${after.date},and(date.eq.${after.date},account_id.gt.${after.account_id})`)
      : query
  })) {
    sweep.push(page)
  }
  return sweep.finish()
}

function roundTo2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100
}

function getBalanceOnOrBeforeDate(
  history: Array<{ date: string; balance: number }>,
  targetDate: string
): number | null {
  let result: number | null = null
  for (const entry of history) {
    if (entry.date <= targetDate) {
      result = entry.balance
    } else {
      break
    }
  }
  return result
}

export async function getAccountGrowthHistory(
  accountId: number,
  startDate: string,
  endDate: string,
  granularity: 'daily' | 'monthly' = 'daily'
): Promise<AccountGrowthDataPoint[]> {
  const supabase = createServerSupabaseClient()
  const { userId } = await auth()

  if (!userId) {
    throw new Error('User not authenticated')
  }

  const windowDays = (Date.parse(endDate) - Date.parse(startDate)) / 86_400_000 + 1
  const history: Array<{ date: string; balance: number }> = []
  const pages = readPages<{ date: string; balance_amount: number | string }>((after, limit) => {
    // One balance per account/date: the inclusive span covers all changes and the opening row.
    const remaining = Number.isInteger(windowDays) ? Math.max(1, windowDays - history.length) : limit
    const query = supabase.from('account_daily_balances').select('date, balance_amount')
      .eq('user_id', userId).eq('account_id', accountId).lte('date', endDate)
      .order('date', { ascending: false }).limit(Math.min(limit, remaining))
    return after ? query.lt('date', after.date) : query
  })
  readHistory: for await (const page of pages) {
    for (const row of page) {
      history.push({ date: row.date, balance: Number(row.balance_amount) })
      if (row.date <= startDate) break readHistory
    }
  }
  history.reverse()

  const firstHistoryDate = history[0]?.date
  if (!firstHistoryDate) return []

  const rangeHasStartingBalance = firstHistoryDate <= startDate

  if (granularity === 'daily') {
    const allDaysInRange = eachDayOfInterval({
      start: new Date(`${startDate}T12:00:00.000Z`),
      end: new Date(`${endDate}T12:00:00.000Z`),
    }).map((date) => format(date, 'yyyy-MM-dd'))

    const effectiveDates = rangeHasStartingBalance
      ? allDaysInRange
      : allDaysInRange.filter((date) => date >= firstHistoryDate)

    if (effectiveDates.length === 0) return []

    const firstBalance = getBalanceOnOrBeforeDate(history, effectiveDates[0])
    if (firstBalance == null) return []

    return effectiveDates.map((date) => {
      const balance = getBalanceOnOrBeforeDate(history, date) ?? firstBalance
      const growthAmount = balance - firstBalance
      const growthPct =
        firstBalance === 0
          ? 0
          : (growthAmount / Math.abs(firstBalance)) * 100

      return {
        date,
        balance: roundTo2(balance),
        growth_amount: roundTo2(growthAmount),
        growth_pct: roundTo2(growthPct),
      }
    })
  }

  const monthStarts = eachMonthOfInterval({
    start: new Date(`${startDate}T12:00:00.000Z`),
    end: new Date(`${endDate}T12:00:00.000Z`),
  })

  const monthKeys = monthStarts.map((month) => format(month, 'yyyy-MM'))
  const firstHistoryMonth = firstHistoryDate.slice(0, 7)
  const effectiveMonths = rangeHasStartingBalance
    ? monthKeys
    : monthKeys.filter((month) => month >= firstHistoryMonth)

  if (effectiveMonths.length === 0) return []

  const firstMonthSnapshotDate = `${effectiveMonths[0]}-01`
  const firstMonthEndDate = format(endOfMonth(new Date(`${firstMonthSnapshotDate}T12:00:00.000Z`)), 'yyyy-MM-dd')
  const firstSnapshotDate = firstMonthEndDate > endDate ? endDate : firstMonthEndDate
  const firstBalance = getBalanceOnOrBeforeDate(history, firstSnapshotDate)

  if (firstBalance == null) return []

  return effectiveMonths.map((month) => {
    const monthDate = `${month}-01`
    const monthEndDate = format(endOfMonth(new Date(`${monthDate}T12:00:00.000Z`)), 'yyyy-MM-dd')
    const snapshotDate = monthEndDate > endDate ? endDate : monthEndDate
    const balance = getBalanceOnOrBeforeDate(history, snapshotDate) ?? firstBalance
    const growthAmount = balance - firstBalance
    const growthPct =
      firstBalance === 0
        ? 0
        : (growthAmount / Math.abs(firstBalance)) * 100

    return {
      date: month,
      balance: roundTo2(balance),
      growth_amount: roundTo2(growthAmount),
      growth_pct: roundTo2(growthPct),
    }
  })
}

/**
 * Backfill balance history for an account from existing transactions.
 * This should be run once per account during migration.
 */
export async function backfillAccountBalances(accountId: number): Promise<void> {
  const supabase = createServerSupabaseClient()
  const { userId } = await auth()
  
  if (!userId) {
    throw new Error('User not authenticated')
  }
  
  // Get account info
  const account = await getAccountById(accountId)
  const category = account.category || getCategoryFromAccountType(account.account_type)
  
  // Get all transactions for this account, ordered by date
  const { data: transactions, error: txError } = await supabase
    .from('transactions')
    .select('*')
    .eq('account_type_id', accountId)
    .eq('user_id', userId)
    .order('date', { ascending: true })
  
  if (txError) throw txError
  
  if (!transactions || transactions.length === 0) {
    // No transactions, just create today's balance with current account balance
    const today = toLocalDateString(new Date())
    await ensureDailyBalance(accountId, today, userId)
    return
  }
  
  // Process transactions day by day
  const dailyDeltas = new Map<string, number>()
  
  for (const tx of transactions) {
    const date = tx.date
    const delta = calculateBalanceDelta(
      tx.transaction_type as 'outgoing' | 'incoming',
      tx.amount,
      category
    )
    
    dailyDeltas.set(date, (dailyDeltas.get(date) || 0) + delta)
  }
  
  // Get starting balance (account's initial balance)
  // We need to work backwards from the current balance
  const currentBalance = parseFloat(account.account_balance) || 0
  
  // Calculate total delta from all transactions
  let totalDelta = 0
  for (const delta of dailyDeltas.values()) {
    totalDelta += delta
  }
  
  // Starting balance = current balance - total delta
  const startingBalance = currentBalance - totalDelta
  
  // Generate daily balances
  const dates = Array.from(dailyDeltas.keys()).sort()
  let runningBalance = startingBalance
  
  const balanceRecords: { user_id: string; account_id: number; date: string; balance_amount: number }[] = []
  
  for (const date of dates) {
    runningBalance += dailyDeltas.get(date) || 0
    balanceRecords.push({
      user_id: userId,
      account_id: accountId,
      date,
      balance_amount: runningBalance
    })
  }
  
  // Insert all balance records (upsert to handle existing)
  if (balanceRecords.length > 0) {
    const { error: insertError } = await supabase
      .from('account_daily_balances')
      .upsert(balanceRecords, { onConflict: 'account_id,date' })
    
    if (insertError) throw insertError
  }
}

/**
 * Backfill all accounts for a user.
 */
export async function backfillAllBalances(): Promise<{ success: boolean; accountsProcessed: number; details: string[] }> {
  const supabase = createServerSupabaseClient()
  const { userId } = await auth()
  
  if (!userId) {
    throw new Error('User not authenticated')
  }
  
  const details: string[] = []
  
  // Get all accounts for the user with their balances and categories
  const { data: accounts, error } = await supabase
    .from('account_types')
    .select('id, account_name, account_balance, category')
    .eq('user_id', userId)
  
  if (error) throw error
  
  const today = toLocalDateString(new Date())
  let processed = 0
  
  for (const account of accounts || []) {
    try {
      // First, try the normal backfill (processes transactions)
      await backfillAccountBalances(account.id)
      
      // Then, ensure there's at least a record for today with current balance
      // This handles accounts that have no transactions
      const { data: existingToday } = await supabase
        .from('account_daily_balances')
        .select('id')
        .eq('account_id', account.id)
        .eq('date', today)
        .single()
      
      if (!existingToday) {
        // No record for today, create one with current balance
        const { error: insertError } = await supabase
          .from('account_daily_balances')
          .insert({
            user_id: userId,
            account_id: account.id,
            date: today,
            balance_amount: parseFloat(account.account_balance) || 0
          })
        
        if (insertError) {
          details.push(`${account.account_name}: Failed to create today's balance - ${insertError.message}`)
        } else {
          details.push(`${account.account_name}: Created today's balance record (${account.account_balance})`)
        }
      } else {
        details.push(`${account.account_name}: Already has today's balance record`)
      }
      
      processed++
    } catch (e) {
      const errorMsg = e instanceof Error ? e.message : String(e)
      details.push(`${account.account_name}: Error - ${errorMsg}`)
      console.error(`Failed to backfill account ${account.id}:`, e)
    }
  }
  
  return { success: true, accountsProcessed: processed, details }
}
