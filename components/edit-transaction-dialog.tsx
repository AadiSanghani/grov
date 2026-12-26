"use client"

import { useEffect, useState, type FormEvent } from "react"
import { toast } from "sonner"
import type { Transaction } from "@/lib/types"
import { getDefaultIncomingSubtypeForCategory, normalizeCalendarDate, toLocalDateString } from "@/lib/utils"
import { TransactionEditorForm, type TransactionDialogProps } from "@/components/transaction-editor/form"
import { parseDraft, useTransactionEditor } from "@/components/transaction-editor/draft"
import { Button } from "@/components/ui/button"
import { updateTransaction } from "@/lib/transactions"
import { getDeductionsByTransactionId } from "@/lib/deductions"
import { reconcileSavedTransaction } from "@/lib/ledger/saved-transaction"

interface EditTransactionDialogProps extends TransactionDialogProps {
  transaction: Transaction | null
  onTransactionUpdated: (id: string, data: Partial<Transaction>) => void
}

export function EditTransactionDialog({
  open,
  onOpenChange,
  transaction,
  onTransactionUpdated,
  onAfterSave,
  accounts,
  categories,
}: EditTransactionDialogProps) {
  const editor = useTransactionEditor(normalizeCalendarDate(new Date()))
  const {
    draft, setDraft, dateField, submitting, setFormErrors, setSaveError,
    setIsSubmitting, merchantNames, addMerchant,
  } = editor
  const applyDate = dateField.apply
  const { transactionType, accountTypeId, toAccountTypeId, category, merchant, notes } = draft

  useEffect(() => {
    if (!open || !transaction) return
    setSaveError("")
    setFormErrors({})
    setDraft(previous => ({
      ...previous,
      transactionType: transaction.transaction_type,
      amount: String(transaction.amount),
      displayAmount: `$${transaction.amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
      merchant: transaction.merchant,
      accountTypeId: String(transaction.account_type_id ?? ""),
      toAccountTypeId: String(transaction.to_account_type_id ?? ""),
      category: transaction.category,
      notes: transaction.notes || "",
      spendingAmount: String(transaction.spending_amount ?? ""),
      displaySpendingAmount: transaction.spending_amount == null ? "$" :
        `$${transaction.spending_amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
    }))
    applyDate(transaction.date)
  }, [open, transaction, applyDate, setDraft, setFormErrors, setSaveError])

  const [deductionsLoading, setDeductionsLoading] = useState(false)
  const [deductionsError, setDeductionsError] = useState(false)
  const [deductionsRetry, setDeductionsRetry] = useState(0)
  useEffect(() => {
    if (!open || !transaction) return
    let cancelled = false
    // Loading is tied to the selected record; stale requests must not overwrite a draft.
    setDraft(previous => ({ ...previous, deductions: [], deductionsOpen: false }))
    setDeductionsError(false)
    setDeductionsLoading(transaction.transaction_type === "incoming")
    if (transaction.transaction_type === "incoming" && transaction.id) {
      getDeductionsByTransactionId(transaction.id).then(deds => {
        if (cancelled) return
        const deductions = deds.map(d => ({
          label: d.label,
          amount: String(d.amount),
          displayAmount: `$${Number(d.amount).toFixed(2)}`,
          targetAccountId: String(d.target_account_id ?? ""),
        }))
        setDraft(previous => ({ ...previous, deductions, deductionsOpen: deductions.length > 0 }))
      }).catch(() => { if (!cancelled) setDeductionsError(true) })
        .finally(() => { if (!cancelled) setDeductionsLoading(false) })
    }
    return () => { cancelled = true }
  }, [open, transaction, deductionsRetry, setDraft])

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (submitting.current) return
    const submittedDate = dateField.commit()
    if (!submittedDate) return
    setSaveError("")
    setFormErrors({})

    if (!transaction?.id || deductionsLoading || deductionsError) return

    const parsed = parseDraft(draft, transaction.affects_balance !== false)
    if (parsed.field !== undefined) {
      setFormErrors({ [parsed.field]: parsed.message })
      return
    }

    const transactionId = transaction.id
    const merchantValue = (transactionType === "transfer" ? (merchant || "Transfer") : merchant).trim()
    const updateData: Partial<Transaction> & { deductions?: { label: string; amount: number; target_account_id?: number | null }[] } = {
      transaction_type: transactionType,
      incoming_subtype:
        transactionType === "incoming"
          ? (transaction.transaction_type === "incoming" && category === transaction.category
            ? transaction.incoming_subtype ?? getDefaultIncomingSubtypeForCategory(category)
            : getDefaultIncomingSubtypeForCategory(category))
          : null,
      amount: parsed.amount,
      merchant: merchantValue,
      date: submittedDate,
      account_type_id: accountTypeId || null,
      category: transactionType === "transfer" ? (category || "transfer") : category,
      notes,
      affects_balance: transaction.affects_balance,
      trip_id: transaction.trip_id,
      trip_entry_id: transaction.trip_entry_id,
      source_type: transaction.source_type,
      spending_amount: transactionType === "outgoing" ? parsed.spendingAmount ?? null : null,
    }
    if (transactionType === "transfer") {
      updateData.to_account_type_id = toAccountTypeId
    } else {
      updateData.to_account_type_id = null
    }
    updateData.deductions = parsed.deductions

    const serverUpdateData: Parameters<typeof updateTransaction>[1] = {
      ...updateData,
      date: toLocalDateString(submittedDate),
    }

    const shouldPersistMerchant =
      transactionType !== "transfer" &&
      merchantValue.length > 0 &&
      !merchantNames.some((m) => m.toLowerCase() === merchantValue.toLowerCase())

    submitting.current = true
    setIsSubmitting(true)
    try {
      if (shouldPersistMerchant) {
        await addMerchant(merchantValue)
      }
      const result = await updateTransaction(transactionId, serverUpdateData)
      onTransactionUpdated(transactionId, reconcileSavedTransaction({ ...transaction, ...updateData }, result))
      toast.success("Transaction saved")
      onOpenChange(false)
      onAfterSave?.()
    } catch (error) {
      setSaveError("Could not save. Your draft is intact; please try again.")
      console.error("Failed to update transaction:", error)
      toast.error("Failed to update transaction. Please try again.", {
        duration: 5000,
        position: "top-right",
      })
    } finally {
      submitting.current = false
      setIsSubmitting(false)
    }
  }

  if (!transaction) return null

  return (
    <TransactionEditorForm
      open={open}
      onOpenChange={onOpenChange}
      accounts={accounts}
      categories={categories}
      editor={editor}
      onSubmit={handleSubmit}
      disabled={deductionsLoading || deductionsError}
    >
      {deductionsLoading && <p role="status" className="text-sm text-muted-foreground">Loading payroll deductions…</p>}
      {deductionsError && (
        <div role="alert" className="text-sm text-destructive">
          Could not load payroll deductions. Retry before saving to keep existing deductions safe.{" "}
          <Button type="button" variant="outline" size="sm" onClick={() => setDeductionsRetry(value => value + 1)}>
            Retry deductions
          </Button>
        </div>
      )}
    </TransactionEditorForm>
  )
}
