"use client"

import { useState, useEffect } from 'react'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { AccountBalanceField } from '@/components/account-balance-field'
import { ASSET_TYPES, LIABILITY_TYPES, accountSubtypes } from '@/lib/account-types'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import type { DisplayAccount } from '@/lib/account-display'
import { updateAccount } from '@/lib/accounts'
import { toast } from 'sonner'

interface EditAccountDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  account: DisplayAccount | null
  onAfterSave: () => Promise<void>
}

const accountTypes = [...ASSET_TYPES, ...LIABILITY_TYPES]

function formatBalanceForDisplay(value: number): string {
  if (value === 0) return '$0'
  const [integerPart, decimalPart] = value.toFixed(2).split('.')
  const formattedInteger = integerPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `$${formattedInteger}.${decimalPart}`
}

export function EditAccountDialog({ open, onOpenChange, account, onAfterSave }: EditAccountDialogProps) {
  const [name, setName] = useState('')
  const [accountType, setAccountType] = useState('')
  const [subtype, setSubtype] = useState('')
  const [balance, setBalance] = useState('')
  const [displayBalance, setDisplayBalance] = useState('$')
  const [errors, setErrors] = useState<{ name?: string; subtype?: string; balance?: string }>({})
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (open && account) {
      setName(account.name)
      setAccountType(account.type)
      const subtypes = accountSubtypes[account.type] || []
      setSubtype(account.subtype && subtypes.includes(account.subtype) ? account.subtype : subtypes[0] || '')
      const bal = account.balance.toString()
      setBalance(bal)
      setDisplayBalance(formatBalanceForDisplay(account.balance))
      setErrors({})
    }
  }, [open, account])

  const handleTypeChange = (typeName: string) => {
    setAccountType(typeName)
    const subtypes = accountSubtypes[typeName] || []
    setSubtype(subtypes[0] || '')
  }

  const handleCancel = () => {
    onOpenChange(false)
  }

  const handleSave = async () => {
    if (!account) return

    const balanceValue = parseFloat(balance)
    const newErrors: { name?: string; subtype?: string; balance?: string } = {}
    if (!name.trim()) newErrors.name = 'Name is required'
    if (!subtype) newErrors.subtype = 'Type is required'
    if (balance === '' || isNaN(balanceValue)) newErrors.balance = 'Balance is required'

    if (Object.keys(newErrors).length > 0) {
      setErrors(newErrors)
      return
    }

    setErrors({})
    setSaving(true)
    try {
      await updateAccount(account.id, {
        name: name.trim(),
        type: accountType,
        subtype,
        ...(balanceValue !== account.balance && { balance: balanceValue }),
      })

      await onAfterSave()
      toast.success('Account updated')
      handleCancel()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to update account')
    } finally {
      setSaving(false)
    }
  }

  if (!account) return null

  return (
    <Dialog open={open} onOpenChange={(o) => !o && handleCancel()}>
      <DialogContent className="max-w-[500px]">
        <DialogHeader>
          <DialogTitle className="text-xl">Edit Account</DialogTitle>
        </DialogHeader>

        <div className="space-y-6">
          <div>
            <label className="text-base font-medium mb-2 block">Name</label>
            <Input
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                if (errors.name) setErrors((prev) => ({ ...prev, name: undefined }))
              }}
              className="w-full"
              placeholder="Account name"
              aria-invalid={!!errors.name}
            />
            {errors.name && <p className="text-sm text-destructive mt-1">{errors.name}</p>}
          </div>

          <div>
            <label className="text-base font-medium mb-2 block">Account type</label>
            <Select value={accountType} onValueChange={handleTypeChange}>
              <SelectTrigger className="w-full" aria-invalid={!!errors.subtype}>
                <SelectValue placeholder="Select type" />
              </SelectTrigger>
              <SelectContent>
                {accountTypes.map((type) => (
                  <SelectItem key={type} value={type}>
                    {type}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div>
            <label className="text-base font-medium mb-2 block">Type</label>
            <Select
              value={subtype}
              onValueChange={(value) => {
                setSubtype(value)
                if (errors.subtype) setErrors((prev) => ({ ...prev, subtype: undefined }))
              }}
            >
              <SelectTrigger className="w-full" aria-invalid={!!errors.subtype}>
                <SelectValue placeholder="Select type" />
              </SelectTrigger>
              <SelectContent>
                {accountSubtypes[accountType]?.map((s) => (
                  <SelectItem key={s} value={s}>
                    {s}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {errors.subtype && <p className="text-sm text-destructive mt-1">{errors.subtype}</p>}
          </div>

          <AccountBalanceField
            value={displayBalance}
            error={errors.balance}
            onChange={(amount, displayAmount) => {
              setBalance(amount)
              setDisplayBalance(displayAmount)
              if (errors.balance) setErrors(prev => ({ ...prev, balance: undefined }))
            }}
          />
        </div>

        <div className="flex gap-3 justify-end pt-4 border-t">
          <Button variant="outline" onClick={handleCancel} className="px-6" disabled={saving}>
            Cancel
          </Button>
          <Button onClick={handleSave} className="px-6 bg-primary text-primary-foreground hover:bg-primary/90" disabled={saving}>
            {saving ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
