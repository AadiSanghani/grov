"use client"

import { useEffect, useMemo, useRef, type FormEvent } from "react"
import { toast } from "sonner"
import type { Transaction } from "@/lib/types"
import { getDefaultIncomingSubtypeForCategory, normalizeCalendarDate, toLocalDateString } from "@/lib/utils"
import { TransactionEditorForm, type TransactionDialogProps } from "@/components/transaction-editor/form"
import { emptyDraft, parseDraft, useTransactionEditor } from "@/components/transaction-editor/draft"
import { createTransaction } from "@/lib/transactions"

interface AddTransactionDialogProps extends TransactionDialogProps {
  defaultDate?: Date
  duplicateFrom?: Transaction | null
}

export function AddTransactionDialog({
  open,
  onOpenChange,
  onAfterSave,
  accounts,
  categories,
  defaultDate,
  duplicateFrom,
}: AddTransactionDialogProps) {
  const resolvedDefaultDate = useMemo(
    () => normalizeCalendarDate(defaultDate ?? new Date()),
    [defaultDate]
  )
  const editor = useTransactionEditor(resolvedDefaultDate)
  const {
    draft, setDraft, dateField, submitting, setFormErrors, setSaveError,
    setIsSubmitting, merchantNames, addMerchant,
  } = editor
  const applyDate = dateField.apply
  const { transactionType, accountTypeId, toAccountTypeId, category, merchant, notes } = draft
  const amountInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    if (duplicateFrom) {
      setDraft(previous => ({
        ...previous,
        transactionType: duplicateFrom.transaction_type,
        amount: String(duplicateFrom.amount),
        displayAmount: `$${duplicateFrom.amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
        merchant: duplicateFrom.merchant,
        accountTypeId: String(duplicateFrom.account_type_id ?? ""),
        toAccountTypeId: String(duplicateFrom.to_account_type_id ?? ""),
        category: duplicateFrom.category ?? "",
        notes: duplicateFrom.notes ?? "",
        spendingAmount: String(duplicateFrom.spending_amount ?? ""),
        displaySpendingAmount: duplicateFrom.spending_amount == null ? "$" : `$${Number(duplicateFrom.spending_amount).toFixed(2)}`,
      }))
    }
    applyDate(resolvedDefaultDate)
  }, [applyDate, open, resolvedDefaultDate, duplicateFrom, setDraft])

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (submitting.current) return
    const submittedDate = dateField.commit()
    if (!submittedDate) return
    setSaveError("")
    setFormErrors({})

    const parsed = parseDraft(draft, true)
    if (parsed.field !== undefined) {
      setFormErrors({ [parsed.field]: parsed.message })
      if (parsed.field === "amount") amountInputRef.current?.focus()
      return
    }

    const merchantValue = (transactionType === "transfer" ? (merchant || "Transfer") : merchant).trim()

    const transactionData: Parameters<typeof createTransaction>[0] = {
      transaction_type: transactionType,
      incoming_subtype:
        transactionType === "incoming"
          ? getDefaultIncomingSubtypeForCategory(category)
          : null,
      amount: parsed.amount,
      merchant: merchantValue,
      date: toLocalDateString(submittedDate),
      account_type_id: accountTypeId,
      category: transactionType === "transfer" ? (category || "transfer") : category,
      notes,
      spending_amount: transactionType === "outgoing" ? parsed.spendingAmount : undefined,
      deductions: parsed.deductions.length > 0 ? parsed.deductions : undefined,
    }
    if (transactionType === "transfer") {
      transactionData.to_account_type_id = toAccountTypeId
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
      await createTransaction(transactionData)
      toast.success("Transaction saved")
      const another = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "another"
      setDraft(another ? { ...emptyDraft, transactionType, accountTypeId } : emptyDraft)
      setFormErrors({})
      applyDate(another ? submittedDate : resolvedDefaultDate)
      if (another) {
        // Carry only context, never amounts, merchant, notes, shares, or deductions.
        requestAnimationFrame(() => amountInputRef.current?.focus())
      } else {
        onOpenChange(false)
      }
      onAfterSave?.()
    } catch (error) {
      setSaveError("Could not save. Your draft is intact; please try again.")
      console.error("Failed to create transaction:", error)
      toast.error("Failed to create transaction. Please try again.", {
        duration: 5000,
        position: "top-right",
      })
    } finally {
      submitting.current = false
      setIsSubmitting(false)
    }
  }

  return (
    <TransactionEditorForm
      open={open}
      onOpenChange={onOpenChange}
      accounts={accounts}
      categories={categories}
      editor={editor}
      onSubmit={handleSubmit}
      create
      amountInputRef={amountInputRef}
    />
  )
}
