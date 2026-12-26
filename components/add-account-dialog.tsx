"use client"

import { useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { AccountBalanceField } from '@/components/account-balance-field'
import { ASSET_TYPES, LIABILITY_TYPES, accountSubtypes } from '@/lib/account-types'
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ArrowLeft } from 'lucide-react';
import { createAccount } from '@/lib/accounts';
import { accountIcons } from '@/lib/constants';

interface AccountFormData {
  name: string;
  subtype: string;
}

interface AddAccountDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAfterSave: () => Promise<void>;
}

const accountGroups = [
  { title: 'Asset', types: ASSET_TYPES, margin: 'mb-6' },
  { title: 'Liability', types: LIABILITY_TYPES, margin: 'mb-4' },
]

export function AddAccountDialog({ open, onOpenChange, onAfterSave }: AddAccountDialogProps) {
  const [selectedAccountType, setSelectedAccountType] = useState<string | null>(null);
  const [formData, setFormData] = useState<AccountFormData>({
    name: '',
    subtype: '',
  });
  const [balance, setBalance] = useState('');
  const [displayBalance, setDisplayBalance] = useState('$');
  const [errors, setErrors] = useState<{ name?: string; subtype?: string; balance?: string }>({});

  const handleAccountTypeSelect = (typeName: string) => {
    setSelectedAccountType(typeName);
    const subtypes = accountSubtypes[typeName] || [];
    setFormData({
      name: '',
      subtype: subtypes[0] || '',
    });
    setBalance('');
    setDisplayBalance('$');
    setErrors({});
  };

  const handleBack = () => {
    setSelectedAccountType(null);
  };

  const handleCancel = () => {
    onOpenChange(false);
    setSelectedAccountType(null);
  };

  const handleSave = async () => {
    if (!selectedAccountType) return;

    const balanceValue = parseFloat(balance);
    const newErrors: { name?: string; subtype?: string; balance?: string } = {};
    if (!formData.name.trim()) newErrors.name = 'Name is required';
    if (!formData.subtype) newErrors.subtype = 'Type is required';
    if (balance === '' || isNaN(balanceValue)) newErrors.balance = 'Balance is required';

    if (Object.keys(newErrors).length > 0) {
      setErrors(newErrors);
      return;
    }

    setErrors({});
    await createAccount({
      type: selectedAccountType,
      name: formData.name.trim(),
      subtype: formData.subtype,
      balance: balanceValue,
    });

    await onAfterSave();
    handleCancel();
  };

  return (
    <Dialog open={open} onOpenChange={handleCancel}>
      <DialogContent className="max-w-[600px] max-h-[90vh] overflow-y-auto shadow-2xl">
        {!selectedAccountType ? (
          <>
            <DialogHeader>
              <DialogTitle className="text-xl">Add Account</DialogTitle>
            </DialogHeader>

            <div className="-mx-6 px-6">
              {accountGroups.map(({ title, types, margin }) => (
                <div key={title} className={margin}>
                  <h3 className="text-muted-foreground text-sm font-medium mb-3">{title}</h3>
                  <div className="space-y-1">
                    {types.map(type => {
                      const Icon = accountIcons[type];
                      return (
                        <button
                          key={type}
                          className="w-full flex items-center gap-3 p-3 rounded-lg hover:bg-muted transition-colors text-left"
                          onClick={() => handleAccountTypeSelect(type)}
                        >
                          <Icon className="size-4 text-muted-foreground" />
                          <span className="text-base">{type}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </>
        ) : (
          <>
            <DialogHeader className="relative">
              <Button
                variant="ghost"
                size="icon"
                className="absolute left-0 top-0 h-8 w-8"
                onClick={handleBack}
                aria-label="Back"
              >
                <ArrowLeft className="h-5 w-5" />
              </Button>
              <DialogTitle className="text-xl pl-10">Add {selectedAccountType} Account</DialogTitle>
            </DialogHeader>

            <div className="space-y-6">
              <div>
                <label className="text-base font-medium mb-2 block">Name</label>
                <Input
                  value={formData.name}
                  onChange={(e) => {
                    setFormData({ ...formData, name: e.target.value });
                    if (errors.name) setErrors((prev) => ({ ...prev, name: undefined }));
                  }}
                  className="w-full"
                  placeholder={`My ${selectedAccountType} Account`}
                  aria-invalid={!!errors.name}
                />
                {errors.name && (
                  <p className="text-sm text-destructive mt-1">{errors.name}</p>
                )}
              </div>

              <div>
                <label className="text-base font-medium mb-2 block">Type</label>
                <Select
                  value={formData.subtype}
                  onValueChange={(value) => {
                    setFormData({ ...formData, subtype: value });
                    if (errors.subtype) setErrors((prev) => ({ ...prev, subtype: undefined }));
                  }}
                >
                  <SelectTrigger className="w-full" aria-invalid={!!errors.subtype}>
                    <SelectValue placeholder="Select type" />
                  </SelectTrigger>
                  <SelectContent>
                    {accountSubtypes[selectedAccountType]?.map((subtype) => (
                      <SelectItem key={subtype} value={subtype}>
                        {subtype}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {errors.subtype && (
                  <p className="text-sm text-destructive mt-1">{errors.subtype}</p>
                )}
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
              <Button
                variant="outline"
                onClick={handleCancel}
                className="px-6"
              >
                Cancel
              </Button>
              <Button
                onClick={handleSave}
                className="px-6 bg-primary text-primary-foreground hover:bg-primary/90"
              >
                Save
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
