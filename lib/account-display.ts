import type { Account } from "./accounts"
import { accountIcons } from "./constants"

export const transformAccountsFromApi = (accountsData: Account[] | null) =>
  (accountsData || []).map((account) => ({
    id: account.id?.toString() || '',
    type: account.account_type,
    name: account.account_name,
    subtype: account.account_subtype || '',
    balance: parseFloat(account.account_balance) || 0,
    icon: accountIcons[account.account_type] || accountIcons['Cash'],
  }));

export type DisplayAccount = ReturnType<typeof transformAccountsFromApi>[number]
