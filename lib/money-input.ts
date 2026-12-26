/** Keep the editable digits and the displayed currency together, including a trailing dot. */
export function readMoneyInput(input: string) {
  let amount = input.replace(/[^0-9.]/g, "")
  const parts = amount.split(".")
  if (parts.length > 2) amount = parts[0] + "." + parts.slice(1).join("")
  if (parts.length === 2) amount = parts[0] + "." + parts[1].slice(0, 2)

  const [integer, decimal] = amount.split(".")
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",")
  return { amount, displayAmount: decimal === undefined ? `$${grouped}` : `$${grouped}.${decimal}` }
}
