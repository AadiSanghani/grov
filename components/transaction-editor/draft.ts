import { useMemo, useRef, useState } from "react"
import { useDataContext } from "@/app/data-context"
import type { Transaction } from "@/lib/types"
import { useTransactionDate } from "./date-field"

interface DeductionDraft {
  label: string
  amount: string
  displayAmount: string
  targetAccountId: string
}

export const emptyDraft = {
  transactionType: "outgoing" as Transaction["transaction_type"],
  amount: "",
  displayAmount: "$",
  spendingAmount: "",
  displaySpendingAmount: "$",
  accountTypeId: "",
  toAccountTypeId: "",
  merchant: "",
  category: "",
  notes: "",
  deductionsOpen: false,
  deductions: [] as DeductionDraft[],
}

export function useTransactionEditor(initialDate: Date) {
  const [draft, setDraft] = useState(emptyDraft)
  const [formErrors, setFormErrors] = useState<Record<string, string>>({})
  const [saveError, setSaveError] = useState("")
  const [isSubmitting, setIsSubmitting] = useState(false)
  const submitting = useRef(false)
  const dateField = useTransactionDate(initialDate)
  const { merchants, addMerchant } = useDataContext()
  const merchantNames = useMemo(() => merchants.map(m => m.name), [merchants])
  return {
    draft, setDraft, formErrors, setFormErrors, saveError, setSaveError,
    isSubmitting, setIsSubmitting, submitting, dateField, merchantNames, addMerchant,
  }
}

export function parseDraft(draft: typeof emptyDraft, requiresAccount: boolean) {
  const amount = parseFloat(draft.amount)
  if (isNaN(amount) || amount <= 0) {
    return { field: "amount", message: "Please enter a valid amount." }
  }
  if (draft.transactionType === "transfer") {
    if (!draft.accountTypeId || !draft.toAccountTypeId) {
      return { field: "account", message: "Please select both From and To accounts." }
    }
    if (draft.accountTypeId === draft.toAccountTypeId) {
      return { field: "toAccount", message: "From and To accounts must be different." }
    }
  } else if (requiresAccount && !draft.accountTypeId) {
    return { field: "account", message: "Please select an account." }
  }

  let spendingAmount = null
  if (draft.transactionType === "outgoing" && draft.spendingAmount !== "") {
    spendingAmount = parseFloat(draft.spendingAmount)
    if (isNaN(spendingAmount) || spendingAmount < 0 || spendingAmount > amount) {
      return { field: "spendingAmount", message: "My share must be between $0 and the total amount." }
    }
  }

  const deductions = []
  if (draft.transactionType === "incoming") {
    for (const [index, row] of draft.deductions.entries()) {
      const label = row.label.trim()
      if (!label) return { field: `deductionLabel-${index}`, message: "Enter a label for this deduction." }
      const deductionAmount = parseFloat(row.amount)
      if (isNaN(deductionAmount) || deductionAmount <= 0) {
        return { field: `deductionAmount-${index}`, message: "Enter a valid amount." }
      }
      deductions.push({
        label, amount: deductionAmount,
        target_account_id: row.targetAccountId ? parseInt(row.targetAccountId, 10) : null,
      })
    }
  }
  return { amount, spendingAmount, deductions }
}
