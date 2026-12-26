import { render, screen } from "@testing-library/react"
import { auth } from "@clerk/nextjs/server"
import { createClient } from "@supabase/supabase-js"
import { afterEach, expect, it, vi } from "vitest"

import { DashboardRecentTransactionsSection } from "@/components/dashboard/recent-transactions-section"
import { DashboardReadError } from "@/components/dashboard/read-error"
import { getRecentTransactionsForAccount } from "@/lib/transactions"
import { createServerSupabaseClient } from "@/ssr/client"

vi.mock("@clerk/nextjs/server", () => ({ auth: vi.fn(async () => ({ userId: "fixture-user" })) }))
vi.mock(import("@/ssr/client"), async (importOriginal) => ({
  ...await importOriginal(),
  createServerSupabaseClient: vi.fn(),
}))
afterEach(() => vi.restoreAllMocks())

const category = { name: "Food", group_name: "Meals", emoji: "🍽️" }
const transfer = {
  transaction_type: "transfer", amount: 12, merchant: "Transfer", date: "2026-01-01",
  account_type_id: 1, to_account_type_id: 2, category: "",
}

function serve(respond: (table: string, method: string) => Response) {
  const requests: string[] = []
  const client = createClient("https://example.test", "synthetic-key", {
    accessToken: async () => null,
    global: { fetch: async (input, init) => {
      const table = new URL(String(input)).pathname.split("/").pop()!
      const method = init?.method ?? "GET"
      requests.push(method + " " + table)
      return respond(table, method)
    } },
  })
  vi.mocked(createServerSupabaseClient).mockReturnValue(client)
  return requests
}

async function loadCard() {
  const section = DashboardRecentTransactionsSection()
  return section.props.children.type()
}

it("reads only categories and recent rows and retains transfers with unavailable account labels", async () => {
  const source = { account_name: "Cash" }
  const destination = { account_name: "Savings" }
  const rows = [
    { ...transfer, id: 1, source_account: source, destination_account: destination },
    { ...transfer, id: 2, source_account: null, destination_account: destination },
    { ...transfer, id: 3, source_account: source, destination_account: null },
    { ...transfer, id: 4, account_type_id: null, to_account_type_id: null, source_account: null, destination_account: null },
  ]
  const requests = serve(table => Response.json(table === "categories" ? [category] : rows))

  render(await loadCard())
  for (const label of ["Cash → Savings", "Unassigned → Savings", "Cash → Unassigned", "Unassigned → Unassigned"]) {
    expect(screen.getByText(label)).toBeVisible()
  }
  expect(requests.sort()).toEqual(["GET categories", "GET transactions"])
})

it("seeds and rereads categories even when the recent list is empty", async () => {
  let seeded = false
  const requests = serve((table, method) => {
    if (table === "transactions") return Response.json([])
    if (method === "POST") {
      seeded = true
      return new Response(null, { status: 201 })
    }
    return Response.json(seeded ? [category] : [])
  })
  const card = await loadCard()
  render(card)
  expect(screen.getByText("Your activity starts here")).toBeVisible()
  expect(card.props.categories).toEqual([category])
  expect(requests.sort()).toEqual(["GET categories", "GET categories", "GET transactions", "POST categories"])
})

it.each(["transactions", "categories"])("shows the dashboard error on a failed %s read", async failedTable => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  serve(table => table === failedTable
    ? Response.json({ message: "Synthetic read error" }, { status: 400 })
    : Response.json(table === "transactions" ? [] : [category]))
  const card = await loadCard()
  expect(card.type).toBe(DashboardReadError)
  expect(card.props.title).toBe("Recent transactions")
})

it("rejects an account-scoped request with a missing account before reading transactions", async () => {
  const requests = serve(() => Response.json([]))
  // A server-action caller can omit an argument at runtime.
  // @ts-expect-error Account is required for this action.
  await expect(getRecentTransactionsForAccount()).rejects.toThrow("Invalid account id")
  expect(requests).toEqual([])
})

it("requires a signed-in caller before reading recent activity or categories", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  vi.mocked(auth, { partial: true }).mockResolvedValue({ userId: null })
  const requests = serve(() => Response.json([]))
  expect((await loadCard()).type).toBe(DashboardReadError)
  expect(requests).toEqual([])
})
