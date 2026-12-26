"use client"

import { useMemo, type FormEventHandler, type ReactNode, type Ref } from "react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command"
import { cn, formatCategoriesForUI } from "@/lib/utils"
import { Check, ChevronsUpDown, MinusCircle, PlusCircle, ArrowRightLeft, Plus, Trash2, ChevronDown, ChevronUp } from "lucide-react"
import type { Account } from "@/lib/accounts"
import type { Category } from "@/lib/categories"
import { PAYROLL_DEDUCTION_LABELS } from "@/lib/payroll-deductions"
import { readMoneyInput } from "@/lib/money-input"
import { useComboboxSearch } from "@/hooks/use-combobox-search"
import { TransactionDateField } from "./date-field"
import { EditorFooter, submitOnShortcut, useEditorFocus } from "./editor-controls"
import type { useTransactionEditor } from "./draft"

export interface TransactionDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  accounts: Account[]
  categories: Category[]
  onAfterSave?: () => void
}

interface EditorFormProps extends TransactionDialogProps {
  editor: ReturnType<typeof useTransactionEditor>
  create?: boolean
  amountInputRef?: Ref<HTMLInputElement>
  onSubmit: FormEventHandler<HTMLFormElement>
  disabled?: boolean
  children?: ReactNode
}

export function TransactionEditorForm({
  editor, open, onOpenChange, accounts, categories, onSubmit, children,
  create = false, disabled = false, amountInputRef,
}: EditorFormProps) {
  const { draft, setDraft, dateField, formErrors, submitting, isSubmitting, saveError, merchantNames } = editor
  const {
    transactionType, amount, displayAmount, displaySpendingAmount, merchant,
    accountTypeId, toAccountTypeId, category, notes, deductionsOpen, deductions,
  } = draft
  function changeDraft(fields: Partial<typeof draft>) {
    setDraft(previous => ({ ...previous, ...fields }))
  }
  const setMerchant = (merchant: string) => changeDraft({ merchant })
  const { inputRef: merchantInputRef, ...merchantCombobox } = useComboboxSearch({ search: merchant, onSearchChange: setMerchant })
  const { inputRef: accountInputRef, ...accountCombobox } = useComboboxSearch()
  const { inputRef: toAccountInputRef, ...toAccountCombobox } = useComboboxSearch()
  const { inputRef: categoryInputRef, ...categoryCombobox } = useComboboxSearch()
  const editorFocus = useEditorFocus()
  const formattedCategories = useMemo(
    () => (categories.length > 0 ? formatCategoriesForUI(categories) : []),
    [categories]
  )

  const investmentAccounts = useMemo(
    () => accounts.filter((a) => a.account_type === "Investments"),
    [accounts]
  )

  function addDeductionRow() {
    setDraft(previous => ({
      ...previous,
      deductions: [...previous.deductions, { label: "", amount: "", displayAmount: "$", targetAccountId: "" }],
    }))
  }

  function removeDeductionRow(index: number) {
    setDraft(previous => ({
      ...previous, deductions: previous.deductions.filter((_, i) => i !== index),
    }))
  }

  function updateDeduction(index: number, field: "label" | "amount" | "targetAccountId", value: string) {
    const fields = field === "amount" ? readMoneyInput(value) : { [field]: value }
    setDraft(previous => ({
      ...previous,
      deductions: previous.deductions.map((row, i) => i === index ? { ...row, ...fields } : row),
    }))
  }

  const deductionTotal = useMemo(
    () => deductions.reduce((sum, d) => sum + (parseFloat(d.amount) || 0), 0),
    [deductions]
  )

  const grossIncome = useMemo(() => {
    const net = parseFloat(amount) || 0
    return net + deductionTotal
  }, [amount, deductionTotal])

  const filteredMerchants = useMemo(
    () => merchantNames.filter((m) => m.toLowerCase().includes(merchant.toLowerCase())),
    [merchantNames, merchant]
  )

  // Check if the current merchant is custom (not in the saved list)
  const isCustomMerchant = merchant && !merchantNames.some(m =>
    m.toLowerCase() === merchant.toLowerCase()
  )

  const selectedCategory = useMemo(
    () => formattedCategories.flatMap((group) => group.items).find((item) => item.value === category),
    [formattedCategories, category]
  )

  const selectedAccount = useMemo(
    () => accounts.find((account) => account.id?.toString() === accountTypeId),
    [accounts, accountTypeId]
  )

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!submitting.current) onOpenChange(next) }}>
      <DialogContent {...editorFocus} className="sm:max-w-[600px] max-h-[90dvh] overflow-y-auto overscroll-contain">
        <DialogHeader>
          <DialogTitle>{create ? "Add transaction" : "Edit transaction"}</DialogTitle>
          <DialogDescription>Keep your ledger up to date. All amounts are in dollars.</DialogDescription>
        </DialogHeader>

        <form
          onSubmit={onSubmit}
          className="space-y-6"
          onKeyDown={submitOnShortcut}
        >
          {children}
          <fieldset disabled={isSubmitting || disabled} className="min-w-0 space-y-5">
            {/* Transaction Type Toggle */}
            <div className="flex gap-2">
              <Button
                type="button"
                variant={transactionType === "outgoing" ? "default" : "outline"}
                className={cn(
                  "min-w-0 flex-1 px-2 text-xs sm:text-sm",
                  transactionType === "outgoing"
                    ? "bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground"
                    : "hover:bg-muted hover:text-foreground"
                )}
                onClick={() => changeDraft({ transactionType: "outgoing" })}
              >
                <MinusCircle className="w-4 h-4 mr-0.5" />
                OUTGOING
              </Button>
              <Button
                type="button"
                variant={transactionType === "incoming" ? "default" : "outline"}
                className={cn(
                  "min-w-0 flex-1 px-2 text-xs sm:text-sm",
                  transactionType === "incoming"
                    ? "bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground"
                    : "hover:bg-muted hover:text-foreground"
                )}
                onClick={() => {
                  changeDraft({ transactionType: "incoming", spendingAmount: "", displaySpendingAmount: "$" })
                }}
              >
                <PlusCircle className="w-4 h-4 mr-0.5" />
                INCOMING
              </Button>
              <Button
                type="button"
                variant={transactionType === "transfer" ? "default" : "outline"}
                className={cn(
                  "min-w-0 flex-1 px-2 text-xs sm:text-sm",
                  transactionType === "transfer"
                    ? "bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground"
                    : "hover:bg-muted hover:text-foreground"
                )}
                onClick={() => {
                  changeDraft({ transactionType: "transfer" })
                }}
              >
                <ArrowRightLeft className="w-4 h-4 mr-0.5" />
                TRANSFER
              </Button>
            </div>

            {/* Amount */}
            <div className="space-y-2">
              <Label htmlFor="amount">Amount</Label>
              <Input
                ref={amountInputRef}
                id="amount"
                type="text"
                placeholder="$0.00"
                value={displayAmount}
                aria-invalid={!!formErrors.amount}
                onChange={(e) => changeDraft(readMoneyInput(e.target.value))}
                className="text-lg"
              />
              {formErrors.amount ? <p className="text-sm text-destructive">{formErrors.amount}</p> : null}
            </div>

            {/* My Share (outgoing only) */}
            {transactionType === "outgoing" && (
              <div className="space-y-2">
                <Label htmlFor="spending-amount">My share</Label>
                <Input
                  id="spending-amount"
                  type="text"
                  placeholder="$0.00"
                  value={displaySpendingAmount}
                  onChange={(e) => {
                    const { amount, displayAmount } = readMoneyInput(e.target.value)
                    changeDraft({ spendingAmount: amount, displaySpendingAmount: displayAmount })
                  }}
                />
                {formErrors.spendingAmount ? <p className="text-sm text-destructive">{formErrors.spendingAmount}</p> : null}
                <p className="text-xs text-muted-foreground">
                  Optional &mdash; leave blank to count the full amount as spending
                </p>
              </div>
            )}

            {/* Payroll Deductions (incoming only) */}
            {transactionType === "incoming" && (
              <div className="space-y-3">
                <button
                  type="button"
                  tabIndex={0}
                  className="flex items-center gap-2 text-sm font-medium text-muted-foreground hover:text-foreground transition-colors"
                  onClick={() => {
                    changeDraft({ deductionsOpen: !deductionsOpen })
                    if (!deductionsOpen && deductions.length === 0) addDeductionRow()
                  }}
                >
                  {deductionsOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                  Payroll Deductions
                  {deductions.length > 0 ? (
                    <span className="text-xs bg-muted rounded-full px-2 py-0.5">
                      {deductions.length}
                    </span>
                  ) : null}
                </button>

                {deductionsOpen && (
                  <div className="space-y-3 rounded-lg border p-4">
                    {deductions.map((ded, index) => (
                      <div key={index} className="space-y-2">
                        {index > 0 && <div className="border-t" />}
                        <div className="flex items-center gap-2">
                          <div className="flex-1 space-y-1">
                            <Label className="text-xs">Label</Label>
                            <Select
                              value={ded.label}
                              onValueChange={(value) => updateDeduction(index, "label", value)}
                            >
                              <SelectTrigger
                                className="h-10 rounded-md px-3 py-2 text-sm"
                                aria-invalid={!!formErrors[`deductionLabel-${index}`]}
                              >
                                <SelectValue placeholder="Select deduction" />
                              </SelectTrigger>
                              <SelectContent>
                                {PAYROLL_DEDUCTION_LABELS.map((label) => (
                                  <SelectItem key={label} value={label}>
                                    {label}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                            {formErrors[`deductionLabel-${index}`] ? <p className="text-xs text-destructive">{formErrors[`deductionLabel-${index}`]}</p> : null}
                          </div>
                          <div className="w-[140px] space-y-1">
                            <Label className="text-xs">Amount</Label>
                            <Input
                              placeholder="$0.00"
                              value={ded.displayAmount}
                              onChange={(e) => updateDeduction(index, "amount", e.target.value)}
                              aria-invalid={!!formErrors[`deductionAmount-${index}`]}
                            />
                            {formErrors[`deductionAmount-${index}`] ? <p className="text-xs text-destructive">{formErrors[`deductionAmount-${index}`]}</p> : null}
                          </div>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="mt-5 shrink-0"
                            onClick={() => removeDeductionRow(index)}
                            aria-label="Remove deduction"
                          >
                            <Trash2 className="h-4 w-4 text-muted-foreground" />
                          </Button>
                        </div>
                        <div className="space-y-1">
                          <Label className="text-xs">Credit to Account (optional)</Label>
                          <select
                            className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                            value={ded.targetAccountId}
                            onChange={(e) => updateDeduction(index, "targetAccountId", e.target.value)}
                          >
                            <option value="">None (e.g. taxes)</option>
                            {investmentAccounts.map((acc) => (
                              <option key={acc.id} value={acc.id?.toString() ?? ""}>
                                {acc.account_name} ({acc.account_subtype})
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    ))}

                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="w-full"
                      onClick={addDeductionRow}
                    >
                      <Plus className="h-4 w-4 mr-1" />
                      Add deduction
                    </Button>

                    {deductions.length > 0 && Number.isFinite(parseFloat(amount)) && parseFloat(amount) > 0 ? (
                      <div className="text-sm text-muted-foreground border-t pt-3 space-y-1">
                        <div className="flex justify-between">
                          <span>Deposit (net)</span>
                          <span>${parseFloat(amount).toLocaleString("en-US", { minimumFractionDigits: 2 })}</span>
                        </div>
                        <div className="flex justify-between">
                          <span>Deductions</span>
                          <span>${deductionTotal.toLocaleString("en-US", { minimumFractionDigits: 2 })}</span>
                        </div>
                        <div className="flex justify-between font-medium text-foreground">
                          <span>Gross</span>
                          <span>${grossIncome.toLocaleString("en-US", { minimumFractionDigits: 2 })}</span>
                        </div>
                      </div>
                    ) : null}
                  </div>
                )}
              </div>
            )}

            {/* Merchant */}
            <div className="space-y-2">
              <Label htmlFor="merchant">Merchant</Label>
              <Popover open={merchantCombobox.open} onOpenChange={merchantCombobox.setOpen}>
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    id="merchant"
                    variant="outline"
                    role="combobox"
                    aria-expanded={merchantCombobox.open}
                    onKeyDown={merchantCombobox.onTriggerKeyDown}
                    className="w-full justify-between font-normal"
                  >
                    {merchant || "Search merchants…"}
                    <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent onOpenAutoFocus={merchantCombobox.onOpenAutoFocus} className="w-(--radix-popover-trigger-width) p-0" align="start">
                  <Command>
                    <CommandInput
                      ref={merchantInputRef}
                      placeholder="Search merchants…"
                      value={merchant}
                      onValueChange={setMerchant}
                    />
                    <CommandList>
                      {isCustomMerchant && (
                        <CommandItem
                          onSelect={() => {
                            merchantCombobox.setOpen(false)
                          }}
                        >
                          Add &quot;{merchant}&quot;
                        </CommandItem>
                      )}
                      <CommandEmpty>No merchant found.</CommandEmpty>
                      <CommandGroup>
                        {filteredMerchants.map((m) => (
                          <CommandItem
                            key={m}
                            value={m}
                            onSelect={(currentValue) => {
                              setMerchant(currentValue)
                              merchantCombobox.setOpen(false)
                            }}
                          >
                            <Check
                              className={cn(
                                "mr-2 h-4 w-4",
                                merchant === m ? "opacity-100" : "opacity-0"
                              )}
                            />
                            {m}
                          </CommandItem>
                        ))}
                      </CommandGroup>
                    </CommandList>
                  </Command>
                </PopoverContent>
              </Popover>
              {!create && formErrors.account ? <p className="text-sm text-destructive">{formErrors.account}</p> : null}
            </div>

            <TransactionDateField value={dateField} />

            {/* From account / Account */}
            <div className="space-y-2">
              <Label htmlFor="account">{transactionType === "transfer" ? "From account" : "Account"}</Label>
              <Popover open={accountCombobox.open} onOpenChange={accountCombobox.setOpen}>
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    id="account"
                    variant="outline"
                    role="combobox"
                    aria-expanded={accountCombobox.open}
                    onKeyDown={accountCombobox.onTriggerKeyDown}
                    className="w-full justify-between font-normal"
                  >
                    {selectedAccount ? (
                      selectedAccount.account_name
                    ) : (
                      transactionType === "transfer" ? "Select from account…" : "Select account…"
                    )}
                    <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent onOpenAutoFocus={accountCombobox.onOpenAutoFocus} className="w-(--radix-popover-trigger-width) p-0" align="start">
                  <Command>
                    <CommandInput
                      ref={accountInputRef}
                      placeholder="Search accounts…"
                      value={accountCombobox.search}
                      onValueChange={accountCombobox.setSearch}
                    />
                    <CommandList>
                      <CommandEmpty>
                        {accounts.length === 0 ? "No accounts found." : "No account found."}
                      </CommandEmpty>
                      <CommandGroup>
                        {accounts.map((account) => (
                          <CommandItem
                            key={account.id}
                            value={account.account_name}
                            onSelect={() => {
                              changeDraft({ accountTypeId: account.id?.toString() || "" })
                              accountCombobox.setOpen(false)
                            }}
                          >
                            <Check
                              className={cn(
                                "mr-2 h-4 w-4",
                                accountTypeId === account.id?.toString() ? "opacity-100" : "opacity-0"
                              )}
                            />
                            {account.account_name}
                          </CommandItem>
                        ))}
                      </CommandGroup>
                    </CommandList>
                  </Command>
                </PopoverContent>
              </Popover>
              {create && formErrors.account ? <p className="text-sm text-destructive">{formErrors.account}</p> : null}
            </div>

            {/* To account (transfer only) */}
            {transactionType === "transfer" ? (
              <div className="space-y-2">
                <Label htmlFor="to-account">To account</Label>
                <Popover open={toAccountCombobox.open} onOpenChange={toAccountCombobox.setOpen}>
                  <PopoverTrigger asChild>
                    <Button
                      type="button"
                      id="to-account"
                      variant="outline"
                      role="combobox"
                      aria-expanded={toAccountCombobox.open}
                      onKeyDown={toAccountCombobox.onTriggerKeyDown}
                      className="w-full justify-between font-normal"
                    >
                      {accounts.find((a) => a.id?.toString() === toAccountTypeId)?.account_name ?? "Select to account…"}
                      <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent onOpenAutoFocus={toAccountCombobox.onOpenAutoFocus} className="w-(--radix-popover-trigger-width) p-0" align="start">
                    <Command>
                      <CommandInput
                        ref={toAccountInputRef}
                        placeholder="Search accounts…"
                        value={toAccountCombobox.search}
                        onValueChange={toAccountCombobox.setSearch}
                      />
                      <CommandList>
                        <CommandEmpty>No account found.</CommandEmpty>
                        <CommandGroup>
                          {accounts
                            .filter((account) => account.id?.toString() !== accountTypeId)
                            .map((account) => (
                              <CommandItem
                                key={account.id}
                                value={account.account_name}
                                onSelect={() => {
                                  changeDraft({ toAccountTypeId: account.id?.toString() || "" })
                                  toAccountCombobox.setOpen(false)
                                }}
                              >
                                <Check
                                  className={cn(
                                    "mr-2 h-4 w-4",
                                    toAccountTypeId === account.id?.toString() ? "opacity-100" : "opacity-0"
                                  )}
                                />
                                {account.account_name}
                              </CommandItem>
                            ))}
                        </CommandGroup>
                      </CommandList>
                    </Command>
                  </PopoverContent>
                </Popover>
                {formErrors.toAccount ? <p className="text-sm text-destructive">{formErrors.toAccount}</p> : null}
              </div>
            ) : null}

            {/* Category (hidden for transfer, optional elsewhere) */}
            {transactionType !== "transfer" ? (
              <div className="space-y-2">
                <Label htmlFor="category">Category</Label>
                <Popover open={categoryCombobox.open} onOpenChange={categoryCombobox.setOpen}>
                  <PopoverTrigger asChild>
                    <Button
                      type="button"
                      id="category"
                      variant="outline"
                      role="combobox"
                      aria-expanded={categoryCombobox.open}
                      onKeyDown={categoryCombobox.onTriggerKeyDown}
                      className="w-full justify-between font-normal"
                    >
                      {selectedCategory ? (
                        <div className="flex items-center">
                          <span aria-hidden="true" className="mr-2">{selectedCategory.emoji}</span>
                          <span>{selectedCategory.label}</span>
                        </div>
                      ) : (
                        "Search categories…"
                      )}
                      <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent onOpenAutoFocus={categoryCombobox.onOpenAutoFocus} className="w-(--radix-popover-trigger-width) p-0 max-h-[800px]" side="right" align="start">
                    <Command>
                      <CommandInput
                        ref={categoryInputRef}
                        placeholder="Search categories…"
                        value={categoryCombobox.search}
                        onValueChange={categoryCombobox.setSearch}
                      />
                      <CommandList className="max-h-[750px]">
                        <CommandEmpty>No category found.</CommandEmpty>
                        {formattedCategories.map((group) => (
                          <CommandGroup key={group.group} heading={group.group}>
                            {group.items.map((item) => (
                              <CommandItem
                                key={item.value}
                                value={item.value}
                                onSelect={(currentValue) => {
                                  changeDraft({ category: currentValue })
                                  categoryCombobox.setOpen(false)
                                }}
                              >
                                <Check
                                  className={cn(
                                    "mr-2 h-4 w-4",
                                    category === item.value ? "opacity-100" : "opacity-0"
                                  )}
                                />
                                <span aria-hidden="true" className="mr-2">{item.emoji}</span>
                                {item.label}
                              </CommandItem>
                            ))}
                          </CommandGroup>
                        ))}
                      </CommandList>
                    </Command>
                  </PopoverContent>
                </Popover>
              </div>
            ) : null}

            {/* Notes */}
            <div className="space-y-2">
              <Label htmlFor="notes">Notes</Label>
              <Input
                id="notes"
                placeholder="Add a note…"
                value={notes}
                onChange={(e) => changeDraft({ notes: e.target.value })}
              />
            </div>
          </fieldset>
          <EditorFooter pending={isSubmitting} error={saveError} create={create} disabled={disabled} />
        </form>
      </DialogContent>
    </Dialog>
  )
}
