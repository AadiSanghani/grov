// @vitest-environment node
import { readFile } from "node:fs/promises"
import { PGlite } from "@electric-sql/pglite"
import { afterAll, beforeAll, expect, it } from "vitest"
import { parseTripCsv } from "../lib/splitwise"
import { buildDraftTransactions, buildImportRows } from "../lib/trip-import-drafts"

const header = "Date;Description;Who Paid;Total;Currency;Local Total;Local Currency;Share Jo;Share Ali;Share Ratio Jo;Category;Transaction Type;Status;Transaction UUID"
const trip = [
  header,
  '2026-12-01;"Tea; and coffee";Jo;12;CAD;1200;JPY;5;7;1;Food;NORMAL;ACTIVE;a',
  "2026-12-01;Laundry;Jo;9;CAD;900;JPY;9;0;1;Other;NORMAL;ACTIVE;b",
  "2026-12-02;Gift;Jo;15;CAD;1500;JPY;0;15;0;Other;NORMAL;ACTIVE;c",
  "2026-12-02;Dinner;Ali;24;CAD;2400;JPY;10;14;1;Food;NORMAL;ACTIVE;d",
  "2026-12-03;Payment;Ali;11;CAD;1100;JPY;11;0;1;;BALANCE;ACTIVE;e",
  "2026-12-03;Solo;Ali;4;CAD;400;JPY;0;4;0;;NORMAL;ACTIVE;f",
  "2026-12-03;Deleted;Ali;4;CAD;400;JPY;0;4;0;;NORMAL;DELETED;g",
].join("\r\n")
const splitwise = [
  "Date,Description,Category,Cost,Currency,Jo,Ali",
  '2026-12-01,"Tea, and coffee",Dining out,12,CAD,7,-7',
  "2026-12-02,Dinner,Dining out,24,CAD,-10,10",
  "2026-12-03,Payment,Payment,3,CAD,3,-3",
  ",Total balance,,,,0,0",
].join("\n")

function prepare(csv: string, selfParticipant = "Jo") {
  const parsed = parseTripCsv(csv, { selfParticipant })
  const drafts = buildDraftTransactions(parsed, {}, "1", "1")
  return { parsed, drafts, rows: buildImportRows(parsed, drafts) }
}

it("uses Tricount base-currency shares, explicit payer and settlement directions", () => {
  const { parsed, rows } = prepare("\uFEFF" + trip)
  expect(parsed.participants).toEqual(["Jo", "Ali"])
  expect(parsed.summary).toMatchObject({ rowCount: 6, expenseCount: 5, paymentCount: 1, totalSelfShare: 24, totalSelfNet: 1 })
  expect(rows.map(r => r.transaction && [r.transaction.amount, r.transaction.spending_amount, r.transaction.affects_balance]))
    .toEqual([[12, 5, true], [9, 9, true], [15, 0, true], [10, 10, false], [11, null, true], null])
  expect(rows[4].transaction?.incoming_subtype).toBe("reimbursement")
  expect(prepare(trip, "Ali").rows[4].transaction).toMatchObject({ transaction_type: "outgoing", spending_amount: 0 })
  expect(() => prepare(trip.replace("BALANCE", "OTHER"))).toThrow("transaction type")
  expect(() => prepare(trip.replace(";5;7;", ";6;7;"))).toThrow("Shares do not match")
})

it("retains Splitwise net-column interpretation, quoted text and genuinely repeated rows", () => {
  const { parsed, rows } = prepare(splitwise)
  expect(parsed.summary).toMatchObject({ rowCount: 3, totalSelfShare: 15, totalSelfNet: 0 })
  expect(rows[0].description).toBe("Tea, and coffee")
  expect(rows[2].transaction).toMatchObject({ transaction_type: "outgoing", spending_amount: 0 })
  const repeated = splitwise + "\n" + splitwise.split("\n")[1]
  const remaining = parseTripCsv(repeated, { importedRows: parsed.rows.map(r => r.rawRow) })
  expect(remaining.previouslyImported).toBe(3)
  expect(remaining.rows.map(r => r.description)).toEqual(["Tea, and coffee"])
})

let db: PGlite
beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon; create role authenticated;
    create schema auth;
    create function auth.jwt() returns jsonb language sql as $$ select '{"sub":"owner"}'::jsonb $$;
    create table account_types (id bigint primary key, user_id text);
    insert into account_types values (1, 'owner'), (2, 'other');
    create table transactions (id bigserial primary key, user_id text, transaction_type text, incoming_subtype text,
      amount numeric, date date, merchant text, category text, notes text, account_type_id bigint, spending_amount numeric);
  `)
  for (const file of ["20260216000000_add_trips", "20260509000000_add_trip_shared_ledger", "20261226122759_import_trip_csv"]) {
    await db.exec(await readFile(`supabase/migrations/${file}.sql`, "utf8"))
  }
  await db.exec(`
    insert into trips(user_id, name) values ('owner','Japan'), ('other','Other');
    grant usage on schema auth to authenticated;
    grant select, insert, update on all tables in schema public to authenticated;
    grant usage on all sequences in schema public to authenticated;
    set role authenticated;
  `)
})
afterAll(async () => { await db?.close() })

async function post(rows: ReturnType<typeof buildImportRows>, tripId = 1) {
  const result = await db.query<{ count: number }>("select import_trip_csv($1, 'export.csv', 'Jo', $2) as count", [tripId, JSON.stringify(rows)])
  return result.rows[0].count
}

it("posts atomically, skips overlapping exports and protects other users' trips and accounts", async () => {
  const { rows } = prepare(trip)
  await expect(post(rows, 2)).rejects.toThrow("Trip not found")
  const invalid = structuredClone(rows)
  invalid[2].transaction!.account_type_id = "2"
  await expect(post(invalid)).rejects.toThrow("Account not found")
  expect((await db.query("select id from trip_import_batches")).rows).toHaveLength(0)
  expect(await post(rows.slice(0, 2))).toBe(2)
  expect(await post(rows)).toBe(3)
  expect(await post(rows)).toBe(0)
  expect((await db.query("select id from trip_transactions")).rows).toHaveLength(5)
  expect((await db.query("select sum(total_self_share)::int as spend, sum(total_self_net)::int as net from trip_import_batches")).rows)
    .toEqual([{ spend: 24, net: 1 }])
  expect((await db.query("select sum(amount)::int as paid from transactions where affects_balance and transaction_type = 'outgoing'")).rows)
    .toEqual([{ paid: 36 }])
  const split = prepare(splitwise).rows
  expect(await post(split)).toBe(3)
  expect(await post([...split, split[0]])).toBe(1)
})
