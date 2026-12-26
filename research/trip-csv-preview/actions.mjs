// Local capture at the server-action boundary. The fixture never connects to a database.
export async function importTripCsv(input) {
  window.posted = input
  return input.draftTransactions.filter(draft => draft.include).length
}
export function createManualSharedExpense() { throw Error("Unexpected manual expense") }
