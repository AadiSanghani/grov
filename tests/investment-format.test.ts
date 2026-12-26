import { expect, it } from "vitest"
import { formatCurrency, formatCurrencyCad, formatSignedCurrency } from "@/components/investments/format"

it("uses each requested currency across repeated calls, currency changes and invalid inputs", () => {
  expect(formatCurrencyCad(12.5)).toBe("$12.50")
  expect(formatCurrency(12.5, "usd")).toBe("US$12.50")
  expect(formatSignedCurrency(-3, "usd")).toBe("-US$3.00")
  expect(() => formatCurrency(1, "invalid")).toThrow(RangeError)
  expect(() => formatCurrency(1, "invalid")).toThrow(RangeError)
  expect(formatCurrencyCad(-0)).toBe("-$0.00")
})
