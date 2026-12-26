import { createRoot } from "react-dom/client"
import { Toaster } from "sonner"
import { TripSharedLedger } from "../../components/trip-shared-ledger"

const categories = ["Travel", "Food", "Transit", "Lodging", "Restaurants", "Expense Reimbursement",
  "Taxi", "Fuel", "Groceries", "Museum", "Fees", "Other"].map((name, i) => ({ name, id: i + 1 }))
const accounts = Array.from({ length: 4 }, (_, i) => ({ id: i + 1, account_name: "Account " + (i + 1) }))
const summary = Object.fromEntries(["myTripSpend", "paidByMe", "paidByOthersForMe", "reimbursements",
  "netBalance", "importedRows", "expenseRows", "paymentRows"].map(key => [key, 0]))
createRoot(document.querySelector("main")).render(<><TripSharedLedger tripId="1" entries={[]} batches={[]}
  summary={summary} accounts={accounts} categories={categories} onAfterChange={async () => {}}/><Toaster /></>)

import { parseTripCsv } from "../../lib/splitwise"
import { buildDraftTransactions } from "../../lib/trip-import-drafts"
window.parseAndDraft = text => buildDraftTransactions(parseTripCsv(text), {}, "1", "1").length
