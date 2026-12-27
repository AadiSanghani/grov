// @vitest-environment node
import { readFile } from "node:fs/promises"
import { PGlite } from "@electric-sql/pglite"
import { createClient } from "@supabase/supabase-js"
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest"
import { createServerSupabaseClient } from "@/ssr/client"
import { applyTripTransactionChanges, getTravelTransactionsForTrip } from "@/lib/trips"

vi.mock("server-only", () => ({}))
vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: "owner" }) }))
vi.mock("@/ssr/client", () => ({ createServerSupabaseClient: vi.fn() }))

let db: PGlite
beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    CREATE ROLE authenticated;
    CREATE ROLE anon;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"sub":"owner"}'::jsonb $$;
    CREATE TABLE transactions(id bigint PRIMARY KEY, user_id text, category text, transaction_type text,
      incoming_subtype text, source_type text DEFAULT 'manual', trip_entry_id bigint);
  `)
  for (const name of ["20260216000000_add_trips", "20261226142946_apply_trip_transaction_changes"]) {
    await db.exec(await readFile(`supabase/migrations/${name}.sql`, "utf8"))
  }
  await db.exec(`
    INSERT INTO trips(user_id, name) VALUES ('owner','Tokyo'), ('owner','Kyoto'), ('other','Nagoya');
    INSERT INTO transactions(id, user_id, category, transaction_type, incoming_subtype) VALUES
      (10,'owner','Travel','outgoing',null), (11,'owner','travel','outgoing',null),
      (12,'owner','TRAVEL','outgoing',null), (13,'owner','Food','outgoing',null),
      (14,'owner','Travel','incoming','reimbursement'), (15,'owner','Travel','outgoing',null),
      (16,'owner','Travel','outgoing',null), (17,'other','Travel','outgoing',null),
      (18,'owner','Travel','outgoing',null), (19,'owner','Travel','outgoing',null);
    UPDATE transactions SET source_type='trip_shared_expense', trip_entry_id=51 WHERE id=13;
    UPDATE transactions SET source_type='trip_settlement', trip_entry_id=52 WHERE id=14;
    GRANT USAGE ON SCHEMA auth TO authenticated;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
    GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO authenticated;
  `)
})
afterAll(async () => { await db?.close() })

beforeEach(async () => {
  await db.exec(`
    RESET ROLE;
    TRUNCATE trip_transactions RESTART IDENTITY;
    INSERT INTO trip_transactions(user_id,trip_id,transaction_id) VALUES
      ('owner',1,10), ('owner',1,11), ('owner',1,12), ('owner',1,13), ('owner',1,14),
      ('owner',2,12), ('owner',2,15), ('other',3,17);
    SET ROLE authenticated;
  `)
})

async function links() {
  return (await db.query<{ link: string }>(`
    SELECT trip_id || '/' || transaction_id AS link FROM trip_transactions ORDER BY trip_id, transaction_id
  `)).rows.map(row => row.link)
}

function intercept() {
  const requests: URL[] = []
  const client = createClient("https://fixture.invalid", "fixture-key", { global: { fetch: async (input, init) => {
    const url = new URL(String(input))
    requests.push(url)
    const params = url.searchParams
    if (url.pathname.endsWith("/rpc/apply_trip_transaction_changes")) {
      const { p_trip, p_add, p_remove } = JSON.parse(String(init?.body))
      try {
        await db.query("SELECT apply_trip_transaction_changes($1, $2, $3)", [p_trip, p_add, p_remove])
        return new Response(null, { status: 204 })
      } catch (error) {
        return Response.json({ message: String(error) }, { status: 400 })
      }
    }
    expect(params.get("user_id")).toBe("eq.owner")
    if (url.pathname.endsWith("/trips")) {
      expect(params.get("id")).toBe("eq.1")
      return Response.json({ id: 1 })
    }
    if (url.pathname.endsWith("/trip_transactions")) {
      expect(params.get("order")).toBe("id.asc")
      const after = Number(params.get("id")?.replace("gt.", "") ?? 0)
      return Response.json((await db.query(`
        SELECT id::int,trip_id::int,transaction_id::int FROM trip_transactions
        WHERE user_id='owner' AND id > $1 ORDER BY id LIMIT 2
      `, [after])).rows)
    }
    expect(url.pathname).toBe("/rest/v1/transactions")
    expect(params.get("transaction_type")).toBe("eq.outgoing")
    return Response.json((await db.query(`
      SELECT id::int, category, transaction_type, '2026-09-01' AS date FROM transactions
      WHERE user_id='owner' AND transaction_type='outgoing' ORDER BY id DESC LIMIT 2
    `)).rows)
  } } })
  vi.mocked(createServerSupabaseClient).mockReturnValue(client)
  return requests
}

it("reads checked and other-trip associations across two-row pages, and saves only explicit IDs", async () => {
  // Order the two visible transactions after the first association page.
  await db.exec("INSERT INTO trip_transactions(user_id,trip_id,transaction_id) VALUES ('owner',1,19), ('owner',2,18)")
  const requests = intercept()
  const rows = await getTravelTransactionsForTrip("1")
  expect(rows.map(({ transaction, associated }) => [transaction.id, associated])).toEqual([["19", true]])
  const cursors = requests.filter(r => r.pathname.endsWith("/trip_transactions")).map(r => r.searchParams.get("id"))
  expect(cursors).toEqual([null, "gt.2", "gt.4", "gt.6", "gt.9", "gt.10"])
  const before = await links()
  const reads = requests.length
  await applyTripTransactionChanges("1", [], [])
  expect(requests).toHaveLength(reads)
  expect(await links()).toEqual(before)
  await applyTripTransactionChanges("1", [], ["19"])
  expect(await links()).toEqual(before.filter(link => link !== "1/19"))
})

it("adds three eligible IDs together and unlinks only the selected trip's copy of a shared link", async () => {
  intercept()
  const before = await links()
  await applyTripTransactionChanges("1", ["16", "18", "19"], ["12"])
  const expected = before.filter(link => link !== "1/12").concat("1/16", "1/18", "1/19").sort()
  expect((await links()).sort()).toEqual(expected)
  await applyTripTransactionChanges("1", ["16", "18", "19"], ["12"])
  expect((await links()).sort()).toEqual(expected)
  expect(expected).toEqual(expect.arrayContaining(["1/10", "1/11", "1/13", "1/14", "2/12"]))
})

it("rejects stale or ineligible additions without committing companion changes", async () => {
  intercept()
  const before = await links()
  for (const id of ["13", "14", "15", "17", "999"]) {
    await expect(applyTripTransactionChanges("1", ["16", id], ["10"])).rejects.toMatchObject({ message: expect.stringContaining("no longer available") })
    expect(await links()).toEqual(before)
  }
  await expect(applyTripTransactionChanges("3", ["16"], ["17"])).rejects.toMatchObject({ message: expect.stringContaining("Trip not found") })
  await expect(applyTripTransactionChanges("1", ["10"], ["10"])).rejects.toMatchObject({ message: expect.stringContaining("Conflicting") })
  expect(await links()).toEqual(before)
})
