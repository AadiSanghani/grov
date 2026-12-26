import type { SplitwiseParseResult } from "./splitwise"
import type { TripImportDraftTransaction } from "./types"

export function buildDraftTransactions(
  preview: SplitwiseParseResult,
  categoryMap: Record<string, string>,
  expenseAccountId: string,
  paymentAccountId: string
): TripImportDraftTransaction[] {
  const drafts: TripImportDraftTransaction[] = []

  for (const row of preview.rows) {
    if (row.postingStatus === "ignored") continue

    const category = categoryMap[row.splitwiseCategory] ?? row.grovCategory
    const base = {
      include: true,
      rowIndex: row.rowIndex,
      date: row.date,
      merchant: row.description,
      category,
      amount: row.selfShare,
      spendingAmount: row.selfShare,
      notes: `Trip shared ledger: ${row.payerNames.join(", ") || "Splitwise"}`,
      sourceRow: row.rawRow,
    }

    if (row.entryKind === "expense" && row.paidBySelf) {
      drafts.push({
        ...base,
        kind: "you_paid" as const,
        accountId: expenseAccountId,
        amount: row.cost,
        affectsBalance: true,
        transactionType: "outgoing" as const,
        incomingSubtype: null,
      })
      continue
    }

    if (row.entryKind === "expense" && !row.paidBySelf) {
      drafts.push({
        ...base,
        kind: "friend_paid" as const,
        accountId: null,
        amount: row.cost,
        affectsBalance: false,
        transactionType: "outgoing" as const,
        incomingSubtype: null,
      })
      continue
    }

    if (row.entryKind === "payment") {
      drafts.push({
        ...base,
        kind: "payment" as const,
        accountId: paymentAccountId,
        category: "expense-reimbursement",
        spendingAmount: null,
        affectsBalance: true,
        transactionType: row.paymentDirection === "sent" ? "outgoing" as const : "incoming" as const,
        incomingSubtype: row.paymentDirection === "sent" ? null : "reimbursement" as const,
      })
    }
  }

  return drafts
}

export function draftIssue(draft: TripImportDraftTransaction): string | null {
  if (!draft.include) return null
  if (!draft.date || !/^\d{4}-\d{2}-\d{2}$/.test(draft.date)) return "Invalid date"
  if (!draft.merchant.trim()) return "Missing merchant"
  if (!draft.category.trim()) return "Missing category"
  if (!Number.isFinite(draft.amount) || draft.amount <= 0) return "Invalid amount"
  if (
    draft.kind !== "payment" &&
    (typeof draft.spendingAmount !== "number" ||
      !Number.isFinite(draft.spendingAmount) ||
      draft.spendingAmount < 0 ||
      (draft.spendingAmount === 0 && draft.kind === "friend_paid"))
  ) {
    return "Invalid my share"
  }
  if (draft.affectsBalance && !draft.accountId) return "Missing account"
  if (
    draft.transactionType === "outgoing" &&
    draft.spendingAmount != null &&
    (draft.spendingAmount < 0 || draft.spendingAmount > draft.amount)
  ) {
    return "My share is invalid"
  }
  return null
}

export function buildImportRows(parsed: SplitwiseParseResult, draftTransactions: TripImportDraftTransaction[]) {
  const drafts = new Map(draftTransactions.map(draft => [draft.rowIndex, draft]))
  return parsed.rows.map(row => {
    const draft = drafts.get(row.rowIndex)
    // The preview omits previously imported transactions.
    const skip = row.postingStatus === 'posted' && !draft
    let transaction = null
    if (row.postingStatus === 'posted' && draft?.include) {
      const kind = row.entryKind === 'payment' ? 'payment' : row.paidBySelf ? 'you_paid' : 'friend_paid'
      const incoming = row.paymentDirection === 'received'
      const affectsBalance = kind !== 'friend_paid'
      const issue = draftIssue({ ...draft, kind, affectsBalance, transactionType: incoming ? 'incoming' : 'outgoing' })
      if (issue) throw new Error(`Row ${row.rowIndex}: ${issue}`)
      transaction = {
        transaction_type: incoming ? 'incoming' : 'outgoing',
        incoming_subtype: incoming ? 'reimbursement' : null,
        amount: affectsBalance ? draft.amount : draft.spendingAmount,
        merchant: draft.merchant, date: draft.date, category: draft.category,
        notes: draft.notes || 'Trip shared ledger import',
        account_type_id: affectsBalance ? draft.accountId : null,
        affects_balance: affectsBalance,
        spending_amount: kind === 'payment' ? (incoming ? null : 0) : draft.spendingAmount,
        source_type: kind === 'payment' ? 'trip_settlement' : 'trip_shared_expense',
      }
    }
    return {
      skip, entry_kind: row.entryKind, payment_direction: row.paymentDirection,
      date: row.date, description: row.description, splitwise_category: row.splitwiseCategory,
      grov_category: draft?.category ?? row.grovCategory, total_cost: row.cost, currency: row.currency,
      self_net: row.selfNet, self_share: row.selfShare, payer_names: row.payerNames,
      participant_amounts: row.participantAmounts, raw_row: row.rawRow,
      transaction,
    }
  })
}
