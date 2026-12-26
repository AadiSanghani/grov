export const PAYROLL_DEDUCTION_LABELS = [
  "RRSP",
  "CPP",
  "CPP2",
  "FIT",
  "PIT",
  "EI",
  "LTD",
  "STD",
  "Critical Illness",
  "Optional Life",
  "AD&D",
  "Stock Offset",
] as const

export const TAX_PAYROLL_DEDUCTION_LABELS = ["CPP", "CPP2", "EI", "FIT", "PIT"] as const
export const INSURANCE_PAYROLL_DEDUCTION_LABELS = [
  "LTD",
  "STD",
  "Critical Illness",
  "Optional Life",
  "AD&D",
] as const

const TAX_PAYROLL_DEDUCTION_LABEL_SET = new Set<string>(TAX_PAYROLL_DEDUCTION_LABELS)
const INSURANCE_PAYROLL_DEDUCTION_LABEL_SET = new Set<string>(
  INSURANCE_PAYROLL_DEDUCTION_LABELS.map((label) => label.toUpperCase())
)

function normalizePayrollLabel(label: string | null | undefined): string {
  return (label ?? "").trim().replace(/\s+/g, " ").toUpperCase()
}

export function isTaxPayrollDeductionLabel(label: string | null | undefined): boolean {
  return TAX_PAYROLL_DEDUCTION_LABEL_SET.has(normalizePayrollLabel(label))
}

export function isInsurancePayrollDeductionLabel(label: string | null | undefined): boolean {
  return INSURANCE_PAYROLL_DEDUCTION_LABEL_SET.has(normalizePayrollLabel(label))
}
