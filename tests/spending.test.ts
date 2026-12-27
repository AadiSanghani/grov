// @vitest-environment node
import { readFile } from "node:fs/promises"
import { PGlite } from "@electric-sql/pglite"
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest"
import { getSpendingSeries } from "@/lib/spending"
import { getCategories } from "@/lib/categories"

const { rpc, auth } = vi.hoisted(() => ({ rpc: vi.fn(), auth: vi.fn() }))
vi.mock("@/ssr/client", () => ({ createServerSupabaseClient: () => ({ rpc }) }))
vi.mock("@clerk/nextjs/server", () => ({ auth }))
vi.mock("@/lib/categories", () => ({ getCategories: vi.fn() }))

let database: PGlite

interface FixtureOverrides {
  user_id?: string
  category?: string | null
  transaction_type?: string
  spending_amount?: number
}

function transaction(date: string, amount: number, overrides: FixtureOverrides = {}) {
  return { date, amount, user_id: "user-a", category: "groceries", transaction_type: "outgoing", ...overrides }
}

async function insertTransactions(rows: ReturnType<typeof transaction>[]) {
  await database.query(`insert into transactions select * from
    jsonb_populate_recordset(null::transactions, $1::jsonb)`, [JSON.stringify(rows)])
}

beforeAll(async () => {
  database = new PGlite()
  await database.exec(`
    create role authenticated;
    create role anon;
    create schema auth;
    create function auth.jwt() returns jsonb language sql stable as
      $$ select current_setting('request.jwt.claims')::jsonb $$;
    grant usage on schema auth to authenticated;
    create table transactions (
      date date, amount numeric, spending_amount numeric, user_id text, category text, transaction_type text
    );
    grant select on transactions to authenticated;
    alter table transactions enable row level security;
    create policy owner_only on transactions for select using (user_id = (select auth.jwt() ->> 'sub'));
    create policy restrict_fixture on transactions as restrictive for select
      using (category is distinct from 'hidden-by-policy');
  `)
  await database.exec(await readFile(new URL("../supabase/migrations/20261226131641_dashboard_spending_totals.sql", import.meta.url), "utf8"))
}, 20000)

afterAll(async () => { await database?.close() })

beforeEach(async () => {
  await database.exec(`reset role; truncate transactions; set request.jwt.claims = '{"sub":"user-a"}';`)
  auth.mockResolvedValue({ userId: "user-a" })
  rpc.mockImplementation(async (name, { p_month_ends }) => {
    expect(name).toBe("get_dashboard_spending")
    await database.exec("set role authenticated")
    const { rows } = await database.query("select public.get_dashboard_spending($1::date[]) as data", [p_month_ends])
    return rows[0]
  })
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date("2026-11-01T01:00:00Z"))
  vi.mocked(getCategories).mockResolvedValue([
    { name: "Groceries", emoji: "", group_name: "Food" },
    { name: "Food Delivery", emoji: "", group_name: "Food" },
  ])
})

afterEach(() => {
  vi.useRealTimers()
})

it("uses the browser's October date even after the server clock reaches November", async () => {
  const series = await getSpendingSeries("this_month_vs_last_month", "2026-10-31")

  expect(series.current.label).toBe("October 2026")
  expect(series.comparison?.label).toBe("September 2026")
  expect(rpc).toHaveBeenCalledWith("get_dashboard_spending", { p_month_ends: ["2026-10-31", "2026-09-30"] })
})

it("moves to November when the browser's date reaches November", async () => {
  const series = await getSpendingSeries("this_month_vs_last_month", "2026-11-01")

  expect(series.current.label).toBe("November 2026")
  expect(rpc).toHaveBeenCalledWith("get_dashboard_spending", { p_month_ends: ["2026-11-01", "2026-10-01"] })
})

it("rejects malformed browser dates", async () => {
  await expect(getSpendingSeries("this_month_vs_last_month", "2026-11-31"))
    .rejects.toThrow("Invalid local date")
  expect(rpc).not.toHaveBeenCalled()
  expect(getCategories).not.toHaveBeenCalled()
})

it("fills every elapsed day with cumulative spending and excludes future spending, transfers, and income", async () => {
  await insertTransactions([
    transaction("2026-11-01", 100, { spending_amount: 30 }),
    transaction("2026-11-01", 20),
    transaction("2026-11-03", 10),
    transaction("2026-11-04", 900),
    transaction("2026-10-31", 900),
    transaction("2026-11-02", 1000, { transaction_type: "incoming" }),
    transaction("2026-11-02", 1000, { transaction_type: "transfer" }),
    transaction("2026-11-02", 1000, { spending_amount: 0 }),
    transaction("2026-10-02", 80),
  ])

  const series = await getSpendingSeries("this_month_vs_last_month", "2026-11-03")

  expect(series.current.points.map((point) => point.amount)).toEqual([50, 50, 60])
  expect(series.current.points.map((point) => point.date)).toEqual(["2026-11-01", "2026-11-02", "2026-11-03"])
  expect(series.current.total).toBe(60)
  expect(series.comparison?.points.map((point) => point.amount)).toEqual([0, 80, 80])
  expect(series.comparison?.total).toBe(80)
  expect(series.categoryChanges).toEqual([
    { category: "groceries", label: "Groceries", current: 60, comparison: 80, difference: -20 },
  ])
})

it("includes new and disappeared categories, orders by absolute change, and limits the breakdown to five", async () => {
  await insertTransactions([
    transaction("2026-11-01", 220, { category: "food-delivery" }),
    transaction("2026-11-01", 100),
    transaction("2026-11-01", 10, { category: "other" }),
    transaction("2026-11-01", 20, { category: "travel" }),
    transaction("2026-11-01", 30, { category: "insurance" }),
    transaction("2026-11-01", 40, { category: "work" }),
    transaction("2026-11-01", 5, { category: "unchanged" }),
    transaction("2026-10-01", 300, { category: "shopping" }),
    transaction("2026-10-01", 50),
    transaction("2026-10-01", 5, { category: "unchanged" }),
  ])

  const series = await getSpendingSeries("this_month_vs_last_month", "2026-11-07")

  expect(series.categoryChanges.map((category) => [category.category, category.difference])).toEqual([
    ["shopping", -300], ["food-delivery", 220], ["groceries", 50], ["work", 40], ["insurance", 30],
  ])
  expect(series.categoryChanges[0]).toMatchObject({ current: 0, comparison: 300 })
  expect(series.categoryChanges[1].label).toBe("Food Delivery")
})

it("matches shorter months without hiding current-month spending after the comparison cutoff", async () => {
  await insertTransactions([
    transaction("2026-03-28", 50),
    transaction("2026-03-31", 1000),
    transaction("2026-02-28", 40),
  ])

  const series = await getSpendingSeries("this_month_vs_last_month", "2026-03-31")

  expect(series.current.points).toHaveLength(31)
  expect(series.current.total).toBe(1050)
  expect(series.comparison?.points).toHaveLength(28)
  expect(series.categoryChanges[0]).toMatchObject({ current: 50, comparison: 40, difference: 10 })
})

it("compares leap years only through days present in both years", async () => {
  const series = await getSpendingSeries("this_month_vs_last_year", "2024-02-29")

  expect(series.current.points).toHaveLength(29)
  expect(series.comparison?.label).toBe("February 2023")
  expect(series.comparison?.points).toHaveLength(28)
})

it("averages matching days in each of the last three months, including months with no spending", async () => {
  await insertTransactions([
    transaction("2026-11-02", 90),
    transaction("2026-10-01", 30),
    transaction("2026-09-02", 90),
  ])

  const series = await getSpendingSeries("this_month_vs_last_3_months", "2026-11-07")

  expect(rpc).toHaveBeenCalledTimes(1)
  expect(rpc).toHaveBeenCalledWith("get_dashboard_spending", {
    p_month_ends: ["2026-11-07", "2026-10-07", "2026-09-07", "2026-08-07"],
  })
  expect(series.comparison?.label).toBe("3-month average")
  expect(series.comparison?.points.map((point) => point.amount)).toEqual([10, 40, 40, 40, 40, 40, 40])
  expect(series.comparison?.total).toBe(40)
  expect(series.categoryChanges[0]).toMatchObject({ current: 90, comparison: 40, difference: 50 })
})

it("uses the common day cutoff across a three-month baseline", async () => {
  const series = await getSpendingSeries("this_month_vs_last_3_months", "2026-05-31")

  expect(series.current.points).toHaveLength(31)
  expect(series.comparison?.points).toHaveLength(28)
  expect(rpc).toHaveBeenCalledWith("get_dashboard_spending", {
    p_month_ends: ["2026-05-31", "2026-04-28", "2026-03-28", "2026-02-28"],
  })
})

it("returns zero cumulative spending and no category changes when there is no spending", async () => {
  const series = await getSpendingSeries("this_month_vs_last_month", "2026-01-07")

  expect(series.current.points.map((point) => point.amount)).toEqual([0, 0, 0, 0, 0, 0, 0])
  expect(series.current.total).toBe(0)
  expect(series.comparison?.label).toBe("December 2025")
  expect(series.comparison?.total).toBe(0)
  expect(series.categoryChanges).toEqual([])
})

it("propagates read failures rather than displaying false zeroes", async () => {
  rpc.mockResolvedValueOnce({ error: new Error("Read failed") })
  await expect(getSpendingSeries("this_month_vs_last_month", "2026-11-07")).rejects.toThrow("Read failed")
})

it("reads only the requested year-over-year windows under the caller's role", async () => {
  await insertTransactions([
    transaction("2024-02-29", 9, { category: null }),
    transaction("2024-02-01", 11, { category: "" }),
    transaction("2023-02-28", 8),
    transaction("2023-12-01", 500),
    transaction("2024-02-01", 600, { category: "hidden-by-policy" }),
    transaction("2024-02-01", 700, { user_id: "user-b" }),
  ])
  const series = await getSpendingSeries("this_month_vs_last_year", "2024-02-29")
  expect(series.current.total).toBe(20)
  expect(series.comparison?.total).toBe(8)
  expect(series.categoryChanges[0]).toMatchObject({ label: "Uncategorized", current: 11 })
  expect((await rpc.mock.results[0].value).data).toHaveLength(3)
  await database.exec(`set request.jwt.claims = '{"sub":"user-b"}'`)
  expect((await getSpendingSeries("this_month_vs_last_year", "2024-02-29")).current.total).toBe(700)
  await database.exec("set role anon")
  await expect(database.query("select public.get_dashboard_spending('{2024-02-29}')")).rejects.toThrow(/permission denied/)
})

it("returns every group in one scalar even past the API row cap", async () => {
  await database.exec(`insert into transactions
    select '2026-11-01', 2, null, 'user-a', 'category-' || n, 'outgoing' from generate_series(1, 1050) n`)
  const series = await getSpendingSeries("this_month_vs_last_month", "2026-11-03")
  expect(series.current.total).toBe(2100)
  expect((await rpc.mock.results[0].value).data).toHaveLength(1050)
})

it("rejects unauthenticated requests before the RPC", async () => {
  auth.mockResolvedValue({ userId: null })
  await expect(getSpendingSeries("this_month_vs_last_month", "2026-11-07")).rejects.toThrow("User not authenticated")
  expect(rpc).not.toHaveBeenCalled()
})

it("propagates category failures", async () => {
  vi.mocked(getCategories).mockRejectedValueOnce(new Error("Category read failed"))
  rpc.mockResolvedValueOnce({ data: [] })
  await expect(getSpendingSeries("this_month_vs_last_month", "2026-11-07")).rejects.toThrow("Category read failed")
})
