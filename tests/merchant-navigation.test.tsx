import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { createClient } from "@supabase/supabase-js"
import { Fragment, type ReactNode } from "react"
import { beforeEach, expect, it, vi } from "vitest"
import { AppShell } from "@/app/app-shell"
import { useDataContext } from "@/app/data-context"
import { getMerchants } from "@/lib/merchants"

let pathname: string
let sessionId: string
const request = vi.fn<typeof fetch>()
const client = createClient("https://example.test", "fixture", {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: request },
})
vi.mock("next/navigation", () => ({ usePathname: () => pathname }))
vi.mock("@clerk/nextjs", () => ({
  SignedIn: Fragment,
  useAuth: () => ({ sessionId }),
}))
vi.mock("@/ssr/client", () => ({ createServerSupabaseClient: () => client, requireUserId: () => "fixture" }))
vi.mock("@/lib/merchants", { spy: true })
vi.mock("@/components/ui/sidebar", () => ({
  SidebarProvider: ({ children }: { children: ReactNode }) => children,
  SidebarTrigger: () => null,
}))
vi.mock("@/components/app-sidebar", () => ({ AppSidebar: () => null }))

function Lookup() {
  const { merchants, addMerchant } = useDataContext()
  return <>
    <output>{merchants.map(m => m.name).join(", ")}</output>
    <button onClick={() => void addMerchant("Bakery")}>Add merchant</button>
  </>
}

function shell() {
  return <AppShell>{pathname === "/transactions" && <Lookup />}</AppShell>
}

function response(rows: unknown) {
  return Response.json(rows)
}

beforeEach(() => {
  pathname = "/dashboard"
  sessionId = "first-session"
  request.mockReset().mockResolvedValue(response([{ name: "Cafe" }]))
})

it("loads merchants on the first ledger visit and retains additions on return", async () => {
  const view = render(shell())
  const counts = () => [vi.mocked(getMerchants).mock.calls.length, request.mock.calls.length]
  await act(async () => {})
  const dashboard = counts()
  pathname = "/transactions"
  view.rerender(shell())
  await screen.findByText("Cafe")
  const first = counts()
  pathname = "/accounts"
  view.rerender(shell())
  pathname = "/transactions"
  view.rerender(shell())
  await screen.findByText("Cafe")
  const back = counts()
  request.mockResolvedValueOnce(response({ name: "Bakery" }))
  fireEvent.click(screen.getByRole("button", { name: "Add merchant" }))
  await screen.findByText("Bakery, Cafe")
  pathname = "/accounts"
  view.rerender(shell())
  pathname = "/transactions"
  view.rerender(shell())
  expect(screen.getByText("Bakery, Cafe")).toBeVisible()
  expect([dashboard, first, back]).toEqual([[0, 0], [1, 1], [1, 1]])
  expect(counts()).toEqual([1, 2])
})

it("retries a failed read on return and seeds an empty list", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {})
  request
    .mockResolvedValueOnce(new Response("unavailable", { status: 400 }))
    .mockResolvedValueOnce(response([]))
    .mockImplementationOnce(async (_, options) => response(JSON.parse(String(options?.body))))
  pathname = "/transactions"
  try {
    const view = render(shell())
    await act(async () => {})
    expect(log).toHaveBeenCalled()
    pathname = "/dashboard"
    view.rerender(shell())
    pathname = "/transactions"
    view.rerender(shell())
    await screen.findByText(/Starbucks/)
    expect(getMerchants).toHaveBeenCalledTimes(2)
    expect(request.mock.calls.map(([, options]) => options?.method)).toEqual(["GET", "GET", "POST"])
  } finally {
    log.mockRestore()
  }
})

it("ignores a late result from a previous session", async () => {
  let finish!: (result: Response) => void
  request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  pathname = "/transactions"
  const view = render(shell())
  await act(async () => {})
  sessionId = "second-session"
  view.rerender(shell())
  await screen.findByText("Cafe")
  await act(async () => finish(response([{ name: "Old session" }])))
  expect(screen.getByText("Cafe")).toBeVisible()
  expect(screen.queryByText("Old session")).toBeNull()
})

it("keeps a merchant added before the first read finishes", async () => {
  let finish!: (result: Response) => void
  request
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    .mockResolvedValueOnce(response({ name: "Bakery" }))
  pathname = "/transactions"
  render(shell())
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1))
  fireEvent.click(screen.getByRole("button", { name: "Add merchant" }))
  await screen.findByText("Bakery")
  await act(async () => finish(response([{ name: "Cafe" }])))
  expect(screen.getByText("Bakery, Cafe")).toBeVisible()
})
