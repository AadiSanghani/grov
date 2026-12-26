import { act, fireEvent, render, screen } from "@testing-library/react"
import { beforeEach, expect, it, vi } from "vitest"
import TripDetailPage from "@/app/trips/[id]/page"

const fixture = vi.hoisted(() => ({
  id: "1", load: vi.fn(), save: vi.fn(), detail: vi.fn(),
}))
vi.mock("next/navigation", () => ({ useParams: () => ({ id: fixture.id }), useRouter: () => ({}) }))
vi.mock("@/lib/trips", () => ({
  getTravelTransactionsForTrip: fixture.load, applyTripTransactionChanges: fixture.save, getTripDetail: fixture.detail,
}))
vi.mock("recharts", () => ({}))
vi.mock("@/lib/accounts", () => ({ getAccounts: async () => [] }))
vi.mock("@/lib/categories", () => ({ getCategories: async () => [] }))
vi.mock("@/lib/trip-shared-ledger", () => ({ getTripSharedLedger: async () => ({}) }))
vi.mock("@/components/trip-shared-ledger", () => ({ TripSharedLedger: () => null }))
vi.mock("@/components/trip-dialog", () => ({ TripDialog: () => null, toTripDialogValues: () => ({}) }))
vi.mock("@/components/page-layout", () => ({
  PageLayout: ({ action, children }: { action?: React.ReactNode; children: React.ReactNode }) => <>{action}{children}</>,
}))

function candidate(id: string, merchant: string, associated: boolean) {
  return { associated, transaction: { id, merchant, date: new Date(2026, 8, 1), amount: 12 } }
}
const candidates = [candidate("10", "Train", true), candidate("11", "Hotel", true), candidate("12", "Plane", false)]

function pending<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}
async function open() {
  fireEvent.click(await screen.findByRole("button", { name: "Associate transactions" }))
}
const saveButton = () => screen.getByRole("button", { name: "Save associations" })
const checkbox = (name: string) => screen.findByRole("checkbox", { name: new RegExp(name) })

beforeEach(() => {
  fixture.id = "1"
  fixture.load.mockReset().mockResolvedValue(candidates)
  fixture.save.mockReset().mockResolvedValue(undefined)
  fixture.detail.mockImplementation(async (id: string) => ({
    trip: { id, name: "Trip " + id }, transactions: [],
    metrics: { dailySpend: [], topCategories: [], totalSpend: 0, transactionCount: 0, avgPerDay: 0, largestExpense: 0 },
  }))
})

it("disables Save on pending and failed loads and accepts a successful empty retry", async () => {
  const first = pending<never>()
  fixture.load.mockReturnValueOnce(first.promise).mockResolvedValueOnce([])
  render(<TripDetailPage />)
  await open()
  expect(saveButton()).toBeDisabled()
  fireEvent.click(saveButton())
  await act(async () => first.reject(new Error("offline")))
  expect(screen.getByRole("alert")).toHaveTextContent("Failed to load")
  expect(saveButton()).toBeDisabled()
  fireEvent.click(screen.getByRole("button", { name: "Retry" }))
  await screen.findByText("No Travel transactions found.")
  expect(saveButton()).toBeEnabled()
  fireEvent.click(saveButton())
  expect(fixture.save).not.toHaveBeenCalled()
})

it("ignores stale loads after closing, reopening and switching trips", async () => {
  const first = pending<typeof candidates>()
  const second = pending<typeof candidates>()
  const third = pending<typeof candidates>()
  fixture.load.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise).mockReturnValueOnce(third.promise)
  const page = render(<TripDetailPage />)
  await open()
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
  await open()
  await act(async () => first.resolve(candidates))
  expect(saveButton()).toBeDisabled()

  fixture.id = "2"
  page.rerender(<TripDetailPage />)
  await open()
  expect(fixture.load.mock.calls).toEqual([["1"], ["1"], ["2"]])
  await act(async () => third.resolve([candidate("20", "Ferry", false)]))
  await act(async () => second.reject(new Error("late failure")))
  expect(screen.queryByRole("alert")).toBeNull()
  fireEvent.click(await checkbox("Ferry"))
  fireEvent.click(saveButton())
  await screen.findByRole("button", { name: "Associate transactions" })
  expect(fixture.save).toHaveBeenCalledWith("2", ["20"], [])
})

it("skips saves for unchanged and restored selections", async () => {
  render(<TripDetailPage />)
  await open()
  await checkbox("Train")
  fireEvent.click(saveButton())
  await open()
  const train = await checkbox("Train")
  fireEvent.click(train)
  fireEvent.click(train)
  fireEvent.click(saveButton())
  expect(fixture.save).not.toHaveBeenCalled()
  expect(fixture.detail).toHaveBeenCalledTimes(1)
})

it("retains edits across search and failed saves, and locks the dialog during retry", async () => {
  const retry = pending<void>()
  fixture.save.mockRejectedValueOnce(new Error("offline")).mockReturnValueOnce(retry.promise)
  render(<TripDetailPage />)
  await open()
  fireEvent.click(await checkbox("Train"))
  fireEvent.change(screen.getByPlaceholderText("Search merchant or date…"), { target: { value: "Plane" } })
  expect(screen.queryByRole("checkbox", { name: /Hotel/ })).toBeNull()
  fireEvent.click(await checkbox("Plane"))
  fireEvent.click(saveButton())
  expect(await screen.findByRole("alert")).toHaveTextContent("Failed to update")
  expect(await checkbox("Plane")).toBeChecked()
  fireEvent.click(saveButton())
  expect(saveButton()).toBeDisabled()
  expect(await checkbox("Plane")).toBeDisabled()
  fireEvent.keyDown(document.activeElement!, { key: "Escape" })
  expect(screen.getByRole("dialog")).toBeVisible()
  fireEvent.click(saveButton())
  expect(fixture.save.mock.calls).toEqual([["1", ["12"], ["10"]], ["1", ["12"], ["10"]]])
  await act(async () => retry.resolve())
  expect(screen.queryByRole("dialog")).toBeNull()
  expect(fixture.detail).toHaveBeenCalledTimes(2)
})

it("ignores a previous trip's save completion while the new trip is being edited", async () => {
  const saving = pending<void>()
  fixture.save.mockReturnValueOnce(saving.promise)
  const page = render(<TripDetailPage />)
  await open()
  fireEvent.click(await checkbox("Plane"))
  fireEvent.click(saveButton())
  fixture.id = "2"
  page.rerender(<TripDetailPage />)
  await open()
  fireEvent.click(await checkbox("Train"))
  await act(async () => saving.resolve())
  expect(await checkbox("Train")).not.toBeChecked()
  expect(fixture.detail.mock.calls).toEqual([["1"], ["2"]])
})
