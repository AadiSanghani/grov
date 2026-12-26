const REQUIRED_COLUMNS = ["Date", "Description", "Category", "Cost", "Currency"]
const MONEY_TOLERANCE = 0.005

export interface SplitwiseParsedRow {
  rowIndex: number
  date: string
  description: string
  splitwiseCategory: string
  grovCategory: string
  cost: number
  currency: string
  paidBySelf: boolean
  selfNet: number
  selfShare: number
  entryKind: "expense" | "payment"
  paymentDirection: "received" | "sent" | null
  payerNames: string[]
  participantAmounts: Record<string, number>
  rawRow: Record<string, string>
  postingStatus: "posted" | "ignored" | "needs_review"
}

export interface SplitwiseParseResult {
  format: "Splitwise" | "Tricount"
  previouslyImported: number
  headers: string[]
  participants: string[]
  rows: SplitwiseParsedRow[]
  currencies: string[]
  suggestedSelfParticipant: string | null
  summary: {
    rowCount: number
    expenseCount: number
    paymentCount: number
    ignoredCount: number
    totalCost: number
    totalSelfShare: number
    totalSelfNet: number
    settled: boolean
  }
}

export function parseCurrencyAmount(value: string | number | null | undefined): number {
  if (value == null) return 0
  const parsed = Number(String(value).replace(/[$,\s]/g, ""))
  return Number.isFinite(parsed) ? parsed : 0
}

function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100
}

function parseCsv(input: string, delimiter: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ""
  let inQuotes = false

  for (let i = 0; i < input.length; i += 1) {
    const char = input[i]
    const next = input[i + 1]

    if (char === '"') {
      if (inQuotes && next === '"') {
        cell += '"'
        i += 1
      } else {
        inQuotes = !inQuotes
      }
    } else if (char === delimiter && !inQuotes) {
      row.push(cell)
      cell = ""
    } else if ((char === "\n" || char === "\r") && !inQuotes) {
      if (char === "\r" && next === "\n") i += 1
      row.push(cell)
      if (row.some((value) => value.trim() !== "")) rows.push(row)
      row = []
      cell = ""
    } else {
      cell += char
    }
  }

  if (inQuotes) throw new Error("CSV contains an unclosed quote")
  if (cell !== "" || row.length > 0) {
    row.push(cell)
    if (row.some((value) => value.trim() !== "")) rows.push(row)
  }

  return rows
}

function inferPayerNames(
  participantAmounts: Record<string, number>,
  selfParticipant: string
): string[] {
  const payers = Object.entries(participantAmounts)
    .filter(([, amount]) => amount > MONEY_TOLERANCE)
    .map(([name]) => name)

  if (payers.length > 0) return payers
  return participantAmounts[selfParticipant] !== undefined ? [selfParticipant] : []
}

function inferDefaultCategory(splitwiseCategory: string): string {
  const value = splitwiseCategory.trim().toLowerCase()
  if (["plane", "hotel", "car", "gas/fuel", "parking"].includes(value)) return "travel"
  if (["dining out", "groceries"].includes(value)) return "restaurants"
  if (value.includes("phone") || value.includes("internet")) return "telecom"
  return "travel"
}

function categoryNameToValue(name: string): string {
  return name.toLowerCase().replace(/\s+/g, '-')
}

function tricountAmount(value: string, field: string, row: number): number {
  if (!/^\d+(?:\.\d+)?$/.test(value?.trim()) || !Number.isFinite(Number(value))) {
    throw new Error(`Invalid ${field} on Tricount row ${row}`)
  }
  return roundMoney(Number(value))
}

function parseTricountRow(raw: Record<string, string>, participants: string[], self: string, rowIndex: number) {
  const payer = raw["Who Paid"].trim()
  if (!participants.includes(payer)) throw new Error(`Unknown payer on Tricount row ${rowIndex}`)
  const type = raw["Transaction Type"].trim()
  if (type !== "NORMAL" && type !== "BALANCE") {
    throw new Error(`Unsupported Tricount transaction type "${type}" on row ${rowIndex}`)
  }
  const cost = tricountAmount(raw.Total, "total", rowIndex)
  const shares = Object.fromEntries(participants.map(name => [
    name, tricountAmount(raw[`Share ${name}`] || "0", `share for ${name}`, rowIndex),
  ]))
  const allocated = roundMoney(Object.values(shares).reduce((sum, share) => sum + share, 0))
  if (cost <= 0 || allocated !== cost) {
    throw new Error(`Shares do not match the total on Tricount row ${rowIndex}`)
  }
  const participantAmounts = Object.fromEntries(participants.map(name =>
    [name, roundMoney((payer === name ? cost : 0) - shares[name])]
  ))
  const selfNet = participantAmounts[self]
  const payment = type === "BALANCE"
  return {
    cost, selfNet, participantAmounts, paidBySelf: payer === self, payerNames: [payer],
    selfShare: payment ? Math.abs(selfNet) : shares[self],
    entryKind: payment ? "payment" as const : "expense" as const,
    splitwiseCategory: payment ? "Payment" : raw["Custom Category"]?.trim() || raw.Category?.trim() || "General",
  }
}

// Match repeated exports by Tricount ID. Splitwise has no row ID, so match the
// full source row and preserve the multiplicity of genuinely identical rows.
function sourceKey(raw: Record<string, string>) {
  if (raw["Who Paid"] && raw["Transaction Type"]) {
    const id = raw["Transaction UUID"] || raw["Transaction ID"]
    if (id) return "tricount:" + id
  }
  return JSON.stringify(Object.keys(raw).sort().map(key => [key, raw[key]]))
}

export function parseTripCsv(
  csvText: string,
  options?: {
    selfParticipant?: string
    categoryMap?: Record<string, string>
    importedRows?: Record<string, string>[]
  }
): SplitwiseParseResult {
  const input = csvText.trimStart()
  const firstLine = input.split(/[\r\n]/, 1)[0]
  const delimiter = parseCsv(firstLine, ";")[0]?.some(cell => cell.trim() === "Who Paid") ? ";" : ","
  const csvRows = parseCsv(input, delimiter)
  if (!csvRows.length) throw new Error("CSV is empty")
  const headers = csvRows[0].map(header => header.trim())
  const tricount = headers.includes("Who Paid") && headers.includes("Total")
  const format = tricount ? "Tricount" : "Splitwise"
  const required = tricount ? ["Date", "Description", "Who Paid", "Total", "Currency", "Transaction Type"] : REQUIRED_COLUMNS
  for (const column of required) {
    if (!headers.includes(column)) throw new Error(`Missing required ${format} column: ${column}`)
  }
  const participants = tricount
    ? headers.filter(h => h.startsWith("Share ") && !h.startsWith("Share Ratio ")).map(h => h.slice(6))
    : headers.filter(h => h && !REQUIRED_COLUMNS.includes(h))
  if (!participants.length) throw new Error("No participant columns found")
  if (new Set(headers).size !== headers.length) throw new Error("Duplicate CSV column names")
  const suggestedSelfParticipant = participants.find(name => name.toLowerCase() === "aadi") ?? participants[0]
  const self = options?.selfParticipant ?? suggestedSelfParticipant
  if (!participants.includes(self)) throw new Error("Selected participant was not found in the CSV")

  const imported = new Map<string, number>()
  for (const raw of options?.importedRows ?? []) {
    const key = sourceKey(raw)
    imported.set(key, (imported.get(key) ?? 0) + 1)
  }
  const rows: SplitwiseParsedRow[] = []
  const currencySet = new Set<string>()
  let previouslyImported = 0
  const seenIds = new Set<string>()
  csvRows.slice(1).forEach((cells, index) => {
    const rowIndex = index + 2
    const rawRow = Object.fromEntries(headers.map((h, i) => [h, cells[i] ?? ""]))
    if (tricount && rawRow.Status && rawRow.Status !== "ACTIVE") {
      if (rawRow.Status === "DELETED") return
      throw new Error(`Unknown Tricount status on row ${rowIndex}: ${rawRow.Status}`)
    }
    // Splitwise exports may end with a non-transaction balance summary.
    if (!tricount && !rawRow.Date.trim() && rawRow.Description.trim() === "Total balance") return
    const key = sourceKey(rawRow)
    if (key.startsWith("tricount:")) {
      if (seenIds.has(key)) throw new Error(`Duplicate Tricount transaction ID on row ${rowIndex}`)
      seenIds.add(key)
    }
    const remaining = imported.get(key) ?? 0
    if (remaining > 0) {
      imported.set(key, remaining - 1)
      previouslyImported++
      return
    }
    const details = tricount ? parseTricountRow(rawRow, participants, self, rowIndex) : parseSplitwiseRow(rawRow, participants, self)
    const { selfNet, selfShare, entryKind, splitwiseCategory, paidBySelf } = details
    if (tricount && !rawRow.Currency.trim()) throw new Error(`Missing base currency on Tricount row ${rowIndex}`)
    const currency = rawRow.Currency?.trim() || "CAD"
    currencySet.add(currency)
    rows.push({
      ...details, rowIndex, rawRow, currency, date: rawRow.Date.trim(),
      description: rawRow.Description.trim() || format + " row",
      grovCategory: categoryNameToValue(options?.categoryMap?.[splitwiseCategory] ?? inferDefaultCategory(splitwiseCategory)),
      paymentDirection: entryKind === "payment" && selfNet !== 0 ? (selfNet < 0 ? "received" : "sent") : null,
      postingStatus: selfShare > MONEY_TOLERANCE || (entryKind === "expense" && paidBySelf) ? "posted" : "ignored",
    })
  })
  const expenseRows = rows.filter((row) => row.entryKind === "expense")
  const paymentRows = rows.filter((row) => row.entryKind === "payment")
  const ignoredRows = rows.filter((row) => row.postingStatus === "ignored")
  const totalSelfNet = roundMoney(rows.reduce((sum, row) => sum + row.selfNet, 0))

  return {
    format, previouslyImported, headers,
    participants,
    rows,
    currencies: Array.from(currencySet),
    suggestedSelfParticipant,
    summary: {
      rowCount: rows.length,
      expenseCount: expenseRows.length,
      paymentCount: paymentRows.length,
      ignoredCount: ignoredRows.length,
      totalCost: roundMoney(expenseRows.reduce((sum, row) => sum + row.cost, 0)),
      totalSelfShare: roundMoney(expenseRows.reduce((sum, row) => sum + row.selfShare, 0)),
      totalSelfNet,
      settled: Math.abs(totalSelfNet) < MONEY_TOLERANCE,
    },
  }
}

function parseSplitwiseRow(raw: Record<string, string>, participants: string[], self: string) {
  const splitwiseCategory = raw.Category.trim() || "General"
  const entryKind: SplitwiseParsedRow["entryKind"] = splitwiseCategory === "Payment" ? "payment" : "expense"
  const cost = roundMoney(parseCurrencyAmount(raw.Cost))
  const participantAmounts = Object.fromEntries(participants.map(name => [name, roundMoney(parseCurrencyAmount(raw[name]))]))
  const selfNet = participantAmounts[self]
  const paidBySelf = selfNet > MONEY_TOLERANCE
  const selfShare = entryKind === "expense" && paidBySelf ? Math.max(0, roundMoney(cost - selfNet)) : Math.abs(selfNet)
  return {
    splitwiseCategory, entryKind, cost, selfNet,
    selfShare, paidBySelf, participantAmounts, payerNames: inferPayerNames(participantAmounts, self),
  }
}

export const parseSplitwiseCsv = parseTripCsv
