import type { CashFlowTransaction, PayrollDeduction } from "@/lib/types"
import { getSpendingAmount, isIncomeForReporting } from "@/lib/utils"
import { isInsurancePayrollDeductionLabel, isTaxPayrollDeductionLabel } from "@/lib/payroll-deductions"

export type AccountMap = Record<
  string,
  { name: string; category: "asset" | "liability"; accountType: string; accountSubtype: string }
>

/** Map of transaction id -> PayrollDeduction[] */
export type DeductionsMap = Record<string, PayrollDeduction[]>

const TOP_INCOME_SOURCES = 12
const TOP_OUTFLOWS = 20
const MIN_SANKEY_HEIGHT = 700
const MAX_SANKEY_HEIGHT = 2200
const NODE_HEIGHT_MULTIPLIER = 28
const NODE_HEIGHT_BUFFER = 4

type SankeyEntry = [string, number]
export type SankeyColumn = "source" | "income" | "use" | "destination"

export interface SankeyDiagramNode {
  id: string
  label: string
  column: SankeyColumn
  value: number
}

export interface SankeyDiagramLink {
  source: string
  target: string
  amount: number
}

export interface SankeyDiagram {
  nodes: SankeyDiagramNode[]
  links: SankeyDiagramLink[]
}

export interface SankeyBuildResult {
  dynamicHeight: number
  isGrouped: boolean
  diagram: SankeyDiagram
  excludedIncompleteTransfers: {
    count: number
    totalAmount: number
    topDestinations: Array<{ destination: string; amount: number }>
  }
  excludedNonCashSpending: {
    count: number
    totalAmount: number
  }
}

function normalizeAggregateLabel(value: string): string {
  return (
    value
      .replace(/\s*-\s*/g, " - ")
      .replace(/\s+/g, " ")
      .trim() || "Unnamed"
  )
}

function sortByAmountDesc(a: SankeyEntry, b: SankeyEntry) {
  if (b[1] !== a[1]) return b[1] - a[1]
  return a[0].localeCompare(b[0])
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function groupTopEntries(
  entries: SankeyEntry[],
  limit: number,
  otherLabel: string
): { entries: SankeyEntry[]; grouped: boolean } {
  const positive = entries.filter(([, amount]) => amount > 0).sort(sortByAmountDesc)
  if (positive.length <= limit) {
    return { entries: positive, grouped: false }
  }

  const kept = positive.slice(0, limit)
  const otherTotal = positive.slice(limit).reduce((sum, [, amount]) => sum + amount, 0)
  const groupedEntries = otherTotal > 0 ? [...kept, [otherLabel, otherTotal] as SankeyEntry] : kept

  return { entries: groupedEntries.sort(sortByAmountDesc), grouped: true }
}

function sumEntries(entries: SankeyEntry[]): number {
  return entries.reduce((sum, [, amount]) => sum + amount, 0)
}

function combineEntries(entries: SankeyEntry[]): SankeyEntry[] {
  const combined = new Map<string, number>()
  entries.forEach(([label, amount]) => {
    if (amount <= 0) return
    combined.set(label, (combined.get(label) || 0) + amount)
  })
  return Array.from(combined.entries())
}

function accumulateAmount(map: Record<string, number>, label: string, amount: number): void {
  if (amount <= 0) return
  const normalizedLabel = normalizeAggregateLabel(label)
  map[normalizedLabel] = (map[normalizedLabel] || 0) + amount
}

function addLink(links: SankeyDiagramLink[], source: string, target: string, amount: number): void {
  if (amount <= 0) return
  links.push({ source, target, amount })
}

export function buildSankeyData(
  transactions: CashFlowTransaction[],
  accountsMap?: AccountMap,
  deductionsMap?: DeductionsMap
): SankeyBuildResult {
  const incomeBySource: Record<string, number> = {}
  const expenseByCategory: Record<string, number> = {}
  const assetTransferByDestination: Record<string, number> = {}
  const deductionByLabel: Record<string, number> = {}
  const taxByLabel: Record<string, number> = {}
  const insuranceByLabel: Record<string, number> = {}
  const investmentContribByDest: Record<string, number> = {}
  const cashSavingsNetChangeByAccount: Record<string, number> = {}
  let totalIncome = 0
  let totalInvestmentContributions = 0
  let excludedIncompleteTransferCount = 0
  let excludedIncompleteTransferTotal = 0
  let excludedNonCashSpendingCount = 0
  let excludedNonCashSpendingTotal = 0
  const excludedIncompleteTransferByDestination: Record<string, number> = {}

  const isCashSavingsAccount = (account: AccountMap[string] | undefined) =>
    account?.accountType === "Cash" && account.accountSubtype === "Savings"
  const adjustCashSavingsNetChange = (accountId: string | null | undefined, amount: number) => {
    if (accountId == null || amount === 0) return
    const normalizedId = String(accountId)
    cashSavingsNetChangeByAccount[normalizedId] =
      (cashSavingsNetChangeByAccount[normalizedId] || 0) + amount
  }

  transactions.forEach((t) => {
    // These entries describe a personal share that was paid by someone else.
    // They belong in spending analysis, but never in a cash-flow report.
    if (t.affects_balance === false) {
      if (t.transaction_type === "outgoing") {
        excludedNonCashSpendingCount += 1
        excludedNonCashSpendingTotal += getSpendingAmount(t)
      }
      return
    }

    if (t.transaction_type === "incoming") {
      if (!isIncomeForReporting(t)) {
        return
      }
      const netAmount = Number(t.amount) || 0
      const account = t.account_type_id != null ? accountsMap?.[t.account_type_id] : undefined
      const isInvestment = account?.accountType === "Investments"

      if (isInvestment && account) {
        const label = `To ${account.name}`
        accumulateAmount(investmentContribByDest, label, netAmount)
        totalInvestmentContributions += netAmount
      } else {
        const category = t.category || "Income"
        const sourceName = (t.merchant || "").trim()
        const incomeLabel = sourceName ? `${category} - ${sourceName}` : category
        const txDeductions = (t.id && deductionsMap?.[t.id]) || t.deductions || []
        const deductionSum = txDeductions.reduce((sum, deduction) => sum + (Number(deduction.amount) || 0), 0)
        const grossAmount = netAmount + deductionSum

        accumulateAmount(incomeBySource, incomeLabel, grossAmount)
        totalIncome += grossAmount

        if (isCashSavingsAccount(account)) {
          adjustCashSavingsNetChange(t.account_type_id, netAmount)
        }

        for (const deduction of txDeductions) {
          const amount = Number(deduction.amount) || 0
          const targetAccount =
            deduction.target_account_id != null ? accountsMap?.[String(deduction.target_account_id)] : undefined

          if (isCashSavingsAccount(targetAccount)) {
            adjustCashSavingsNetChange(String(deduction.target_account_id), amount)
          } else if (targetAccount?.category === "asset") {
            accumulateAmount(assetTransferByDestination, `To ${targetAccount.name}`, amount)
          } else if (isTaxPayrollDeductionLabel(deduction.label)) {
            accumulateAmount(taxByLabel, deduction.label || "Tax", amount)
          } else if (isInsurancePayrollDeductionLabel(deduction.label)) {
            accumulateAmount(insuranceByLabel, deduction.label || "Insurance", amount)
          } else {
            accumulateAmount(deductionByLabel, deduction.label || "Deduction", amount)
          }
        }
      }
    } else if (t.transaction_type === "outgoing") {
      const spendingAmount = getSpendingAmount(t)
      accumulateAmount(expenseByCategory, t.category || "Expense", spendingAmount)
      const account = t.account_type_id != null ? accountsMap?.[t.account_type_id] : undefined
      if (isCashSavingsAccount(account)) {
        adjustCashSavingsNetChange(t.account_type_id, -spendingAmount)
      }
    } else if (t.transaction_type === "transfer" && t.to_account_type_id && accountsMap) {
      const toAccount = accountsMap[t.to_account_type_id]
      const fromAccount = t.account_type_id != null ? accountsMap[t.account_type_id] : undefined
      const amount = Number(t.amount) || 0

      if (!toAccount || amount <= 0) {
        return
      }
      if (!fromAccount) {
        if (toAccount.category !== "asset") return
        const destinationLabel = normalizeAggregateLabel(`To ${toAccount.name}`)
        excludedIncompleteTransferCount += 1
        excludedIncompleteTransferTotal += amount
        excludedIncompleteTransferByDestination[destinationLabel] =
          (excludedIncompleteTransferByDestination[destinationLabel] || 0) + amount
        return
      }

      const isCashToCash = fromAccount.accountType === "Cash" && toAccount.accountType === "Cash"
      const isFromCashSavings = isCashSavingsAccount(fromAccount)
      const isToCashSavings = isCashSavingsAccount(toAccount)
      if (isFromCashSavings) {
        adjustCashSavingsNetChange(t.account_type_id, -amount)
      }
      if (isToCashSavings) {
        adjustCashSavingsNetChange(t.to_account_type_id, amount)
      }

      if (toAccount.category !== "asset") {
        return
      }

      const isSameAccountBucketTransfer =
        fromAccount.category === "asset" &&
        fromAccount.accountType === toAccount.accountType &&
        fromAccount.accountSubtype === toAccount.accountSubtype

      if (isToCashSavings) {
        return
      }

      if (isCashToCash || isSameAccountBucketTransfer) {
        return
      }

      accumulateAmount(assetTransferByDestination, `To ${toAccount.name}`, amount)
    }
  })

  // Cash savings contributes only its net change. Any funds later spent or
  // transferred out are already represented by those downstream flows.
  for (const [accountId, netChange] of Object.entries(cashSavingsNetChangeByAccount)) {
    const account = accountsMap?.[accountId]
    if (account) {
      accumulateAmount(assetTransferByDestination, `To ${account.name}`, netChange)
    }
  }

  const totalIncomeLabel = "Total Income"
  const investmentContribLabel = "Direct Investment Deposits"
  const savingsHubLabel = "Savings"
  const spendingHubLabel = "Spending & Deductions"
  const taxesHubLabel = "Taxes"
  const insuranceHubLabel = "Insurance"
  const remainingSavingsLabel = "Remaining Savings"
  const cashDrawdownLabel = "Existing Cash Used"
  const groupedIncomeSources = groupTopEntries(
    Object.entries(incomeBySource),
    TOP_INCOME_SOURCES,
    "Other Income Sources"
  )
  const groupedCashOutflows = groupTopEntries(
    combineEntries([...Object.entries(expenseByCategory), ...Object.entries(deductionByLabel)]),
    TOP_OUTFLOWS,
    "Other Outflows"
  )
  const groupedTaxOutflows = groupTopEntries(
    Object.entries(taxByLabel),
    TOP_OUTFLOWS,
    "Other Taxes"
  )
  const groupedInsuranceOutflows = groupTopEntries(
    Object.entries(insuranceByLabel),
    TOP_OUTFLOWS,
    "Other Insurance"
  )
  const groupedWealthDestinations = groupTopEntries(
    combineEntries([...Object.entries(assetTransferByDestination), ...Object.entries(investmentContribByDest)]),
    TOP_OUTFLOWS,
    "Other Investment & Savings Transfers"
  )

  const links: SankeyDiagramLink[] = []
  const nodeValues = new Map<string, Omit<SankeyDiagramNode, "id">>()
  const registerNode = (label: string, column: SankeyColumn, value: number) => {
    if (value <= 0) return
    const current = nodeValues.get(label)
    if (!current) {
      nodeValues.set(label, { label, column, value })
      return
    }
    current.value = Math.max(current.value, value)
  }

  groupedIncomeSources.entries.forEach(([sourceLabel, amount]) => {
    registerNode(sourceLabel, "source", amount)
    addLink(links, sourceLabel, totalIncomeLabel, amount)
  })

  const spendingTotal = sumEntries(groupedCashOutflows.entries)
  const taxesTotal = sumEntries(groupedTaxOutflows.entries)
  const insuranceTotal = sumEntries(groupedInsuranceOutflows.entries)
  const wealthDestinationTotal = sumEntries(groupedWealthDestinations.entries)
  const requestedOutflows = spendingTotal + taxesTotal + insuranceTotal + wealthDestinationTotal
  const cashDrawdownTotal = Math.max(0, requestedOutflows - totalIncome - totalInvestmentContributions)
  const totalAvailableFunds = totalIncome + totalInvestmentContributions + cashDrawdownTotal
  const remainingIncome = Math.max(0, totalAvailableFunds - requestedOutflows)
  const savingsTotal = wealthDestinationTotal + remainingIncome

  if (cashDrawdownTotal > 0) {
    registerNode(cashDrawdownLabel, "source", cashDrawdownTotal)
    addLink(links, cashDrawdownLabel, totalIncomeLabel, cashDrawdownTotal)
  }
  if (totalInvestmentContributions > 0) {
    registerNode(investmentContribLabel, "source", totalInvestmentContributions)
    addLink(links, investmentContribLabel, totalIncomeLabel, totalInvestmentContributions)
  }

  registerNode(totalIncomeLabel, "income", totalAvailableFunds)

  const registerHub = (label: string, total: number) => {
    if (total > 0) {
      registerNode(label, "use", total)
      addLink(links, totalIncomeLabel, label, total)
    }
  }
  registerHub(spendingHubLabel, spendingTotal)
  registerHub(taxesHubLabel, taxesTotal)
  registerHub(insuranceHubLabel, insuranceTotal)
  registerHub(savingsHubLabel, savingsTotal)

  const registerDestinations = (hub: string, entries: SankeyEntry[]) => {
    for (const [label, amount] of entries) {
      registerNode(label, "destination", amount)
      addLink(links, hub, label, amount)
    }
  }
  registerDestinations(savingsHubLabel, groupedWealthDestinations.entries)
  registerDestinations(spendingHubLabel, groupedCashOutflows.entries)
  registerDestinations(taxesHubLabel, groupedTaxOutflows.entries)
  registerDestinations(insuranceHubLabel, groupedInsuranceOutflows.entries)

  if (remainingIncome > 0) {
    registerNode(remainingSavingsLabel, "destination", remainingIncome)
    addLink(links, savingsHubLabel, remainingSavingsLabel, remainingIncome)
  }

  const nodes = Array.from(nodeValues, ([id, node]) => ({ id, ...node }))

  const leftNodes =
    groupedIncomeSources.entries.length + (cashDrawdownTotal > 0 ? 1 : 0) + (totalInvestmentContributions > 0 ? 1 : 0)
  const useNodes = (spendingTotal > 0 ? 1 : 0) + (taxesTotal > 0 ? 1 : 0) + (insuranceTotal > 0 ? 1 : 0) + (savingsTotal > 0 ? 1 : 0)
  const rightNodes = groupedCashOutflows.entries.length + groupedTaxOutflows.entries.length + groupedInsuranceOutflows.entries.length + groupedWealthDestinations.entries.length + (remainingIncome > 0 ? 1 : 0)
  const maxColumnNodes = Math.max(leftNodes, rightNodes)
  const dynamicHeight = clamp(
    (maxColumnNodes + useNodes + NODE_HEIGHT_BUFFER) * NODE_HEIGHT_MULTIPLIER,
    MIN_SANKEY_HEIGHT,
    MAX_SANKEY_HEIGHT
  )
  const isGrouped = groupedIncomeSources.grouped || groupedCashOutflows.grouped || groupedTaxOutflows.grouped || groupedInsuranceOutflows.grouped || groupedWealthDestinations.grouped
  const excludedIncompleteTopDestinations = Object.entries(excludedIncompleteTransferByDestination)
    .filter(([, amount]) => amount > 0)
    .sort(sortByAmountDesc)
    .slice(0, 3)
    .map(([destination, amount]) => ({ destination, amount }))
  const excludedIncompleteTransfers = {
    count: excludedIncompleteTransferCount,
    totalAmount: excludedIncompleteTransferTotal,
    topDestinations: excludedIncompleteTopDestinations,
  }
  const excludedNonCashSpending = {
    count: excludedNonCashSpendingCount,
    totalAmount: excludedNonCashSpendingTotal,
  }

  return {
    dynamicHeight,
    isGrouped,
    diagram: { nodes, links },
    excludedIncompleteTransfers,
    excludedNonCashSpending,
  }
}
