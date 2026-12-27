// Run from the new checkout. Pass a checkout path to benchmark its list action.
// node research/trip-list-summaries.mjs [checkout] [links=2500] [trips=4] [cap=1000]
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { compileFunction } from 'node:vm'
import { PGlite } from '@electric-sql/pglite'
import { build } from 'esbuild'

const [checkout = '.', links = '2500', trips = '4', cap = '1000'] = process.argv.slice(2)
const [nLinks, nTrips, rowCap] = [links, trips, cap].map(Number)
const owner = 'waterfall-fixture'
const db = new PGlite()
await db.exec(`
  create schema auth;
  create function auth.jwt() returns jsonb language sql stable as
    $$ select current_setting('request.jwt.claims')::jsonb $$;
  create role authenticated;
  create role anon;
  create table transactions (
    id bigint primary key, user_id text, transaction_type text, amount numeric, merchant text,
    date date, account_type_id bigint, category text, notes text, spending_amount numeric
  );
  alter table transactions enable row level security;
  create policy own on transactions for select using (user_id = auth.jwt()->>'sub');
`)
for (const name of ['20260216000000_add_trips', '20261226125419_trip_list_summaries']) {
  await db.exec(await readFile(new URL(`../supabase/migrations/${name}.sql`, import.meta.url), 'utf8'))
}
await db.exec(`
  insert into trips(id,user_id,name,start_date,end_date,created_at,updated_at)
    select i,'waterfall-fixture','Trip '||i,'2026-12-01','2026-12-26',null,null from generate_series(1,${nTrips}) i;
  insert into transactions select i,'waterfall-fixture','outgoing',10,'Fixture','2026-12-01',1,'travel',null,null
    from generate_series(1,${nLinks}) i;
  insert into trip_transactions (id,user_id,trip_id,transaction_id)
    select id,user_id,1+(id-1)%${nTrips},id from transactions;
  analyze;
  grant usage on schema auth to authenticated;
  grant select on trips, transactions, trip_transactions to authenticated;
  set role authenticated;
  set request.jwt.claims = '{"sub":"waterfall-fixture"}';
`)

// Use the selected checkout's actual server action/SDK and replace only Clerk.
const bundle = await build({
  entryPoints: [resolve(checkout, 'lib/trips.ts')], tsconfig: resolve(checkout, 'tsconfig.json'),
  platform: 'node', conditions: ['react-server'], format: 'cjs', bundle: true, write: false,
  external: ['@supabase/supabase-js', 'date-fns', 'clsx', 'tailwind-merge'],
  plugins: [{ name: 'clerk-fixture', setup(plugin) {
    plugin.onResolve({ filter: /^@clerk\/nextjs\/server$/ }, () => ({ path: 'auth', namespace: 'fixture' }))
    plugin.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
      contents: `export async function auth() { return { userId: '${owner}', getToken: async () => 'fixture' } }`,
    }))
  } }],
})
const mod = { exports: {} }
compileFunction(bundle.outputFiles[0].text, ['module', 'exports', 'require'])(
  mod, mod.exports, createRequire(import.meta.url),
)

let trace
let serverError
// Translate just the requests used by the three readers into equivalent SQL over the same DB.
async function handle(req, res) {
  const { pathname, searchParams: q } = new URL(req.url, 'http://localhost')
  const table = pathname.split('/').pop()
  assert.equal(req.headers.authorization, 'Bearer fixture')
  const begin = performance.now()
  let body, count, returned
  if (table === 'get_trip_list_summaries') {
    assert.equal(req.method, 'POST')
    if (req.headers.prefer?.includes('count=exact')) {
      count = 1
      returned = 1
    }
    body = (await db.query('select public.get_trip_list_summaries()::text as body')).rows[0].body
    // json_agg(row) can contain whitespace between rows. HTTP fixture uses compact JSON throughout.
    body = JSON.stringify(JSON.parse(body))
  } else {
    assert.equal(req.method, 'GET')
    assert.equal(q.get('user_id'), 'eq.' + owner)
    const ids = (key) => q.get(key).slice(4, -1).split(',').map(Number)
    const params = [owner]
    let from, selection, where, order = ''
    if (table === 'trips') {
      assert.equal(q.get('select'), '*')
      from = 'trips t'
      selection = 't.*'
      where = 't.user_id=$1'
      order = 'order by t.created_at desc,t.id'
      if (q.has('or')) {
        // All fixture trips have a NULL timestamp and are tied by ID.
        params.push(Number(/id.gt\.(\d+)/.exec(q.get('or'))[1]))
        where += ' and t.id > $2'
      }
    } else if (table === 'transactions') {
      assert.equal(q.get('select'), '*')
      from = 'transactions t'
      selection = 't.*'
      where = 't.user_id=$1 and t.id=any($2::bigint[])'
      params.push(ids('id'))
    } else {
      assert.equal(table, 'trip_transactions')
      from = 'trip_transactions l'
      selection = 'l.transaction_id,l.trip_id'
      where = 'l.user_id=$1 and l.trip_id=any($2::bigint[])'
      params.push(ids('trip_id'))
      if (q.get('select').includes('transactions!')) {
        assert.equal(q.get('select'), 'id,trip_id,transactions!trip_transactions_transaction_id_fkey(*)')
        assert.equal(q.get('transactions.user_id'), 'eq.' + owner)
        from += ' left join transactions tx on tx.id=l.transaction_id and tx.user_id=$1'
        selection = 'l.id,l.trip_id,row_to_json(tx) as transactions'
        order = 'order by l.id'
        if (q.has('id')) {
          params.push(Number(q.get('id').slice(3)))
          where += ' and l.id > $3'
        }
      }
    }
    if (req.headers.prefer?.includes('count=exact')) {
      count = (await db.query(`select count(*) from ${from} where ${where}`, params)).rows[0].count
    }
    const limit = Math.min(rowCap, Number(q.get('limit') ?? rowCap))
    const { rows } = await db.query(`select coalesce(json_agg(r),'[]') as rows from (
      select ${selection} from ${from} where ${where} ${order} limit ${limit}
    ) r`, params)
    returned = rows[0].rows.length
    body = JSON.stringify(rows[0].rows)
  }
  if (trace.moveLink && table === 'trip_transactions') {
    // The published reader has seen this expense in trip 1. Its next trip page starts at 201.
    trace.moveLink = false
    await db.exec('reset role; update trip_transactions set trip_id=201 where id=1; set role authenticated')
  }
  trace.sqlMs += performance.now() - begin
  await delay(trace.delay)
  trace.calls++
  const bytes = Buffer.byteLength(body)
  res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': bytes,
    ...(count != null && { 'Content-Range': `${returned ? '0-' + (returned - 1) : '*'}/${count}` }) })
  if (trace.drop) {
    res.write(body.slice(0, Math.ceil(body.length / 2)))
    await delay(1)
    res.destroy()
  } else {
    trace.bytes += bytes
    res.end(body)
  }
}

const server = createServer({ maxHeaderSize: 100000 }, (req, res) => {
  handle(req, res).catch(error => { serverError = error; res.writeHead(500).end() })
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:' + server.address().port
process.env.NEXT_PUBLIC_SUPABASE_KEY = 'fixture'
async function run(latency, drop = false) {
  trace = { delay: latency, drop, calls: 0, bytes: 0, sqlMs: 0 }
  const start = performance.now()
  const cpu = process.cpuUsage()
  const action = mod.exports.getTripsWithMetrics()
  if (drop) {
    await assert.rejects(action)
  } else {
    const rows = await action
    assert.equal(rows.length, nTrips)
    // Original non-paging caller is also exercised with a sufficiently large cap.
    for (let i = 0; i < rows.length; i++) {
      const n = Math.floor((nLinks + nTrips - 1 - i) / nTrips)
      assert.equal(rows[i].id, String(i + 1))
      assert.deepEqual(rows[i].metrics, {
        totalSpend: n * 10, transactionCount: n, largestExpense: n ? 10 : 0, avgPerDay: n * 10 / 26,
      })
    }
  }
  const used = process.cpuUsage(cpu)
  return { calls: trace.calls, bytes: trace.bytes, ms: Math.round(performance.now() - start),
    cpuMs: Math.round((used.user + used.system) / 1000), sqlAndEncodingMs: Math.round(trace.sqlMs) }
}
try {
  const cold = await run(40)
  console.log(JSON.stringify({ checkout, nLinks, nTrips, rowCap, cold }))
  await run(0)
  for (const latency of [2, 40]) {
    const runs = []
    for (let i = 0; i < 5; i++) runs.push(await run(latency))
    console.log(JSON.stringify({ checkout, nLinks, nTrips, rowCap, latency, runs }))
  }
  await run(2, true)
  await run(2) // A new action after the interrupted body must return every trip.
  if (process.env.RELINK_DURING_READ === '1') {
    assert(nTrips > 200 && nLinks > 0 && rowCap >= 200)
    trace = { delay: 0, calls: 0, bytes: 0, sqlMs: 0, moveLink: true }
    const during = await mod.exports.getTripsWithMetrics()
    assert.equal(trace.moveLink, false, 'Run the relink probe against the published #41 reader')
    const after = await mod.exports.getTripsWithMetrics()
    const spend = rows => rows.reduce((sum, row) => sum + row.metrics.totalSpend, 0)
    assert.equal(spend(during), (nLinks + 1) * 10)
    assert.equal(spend(after), nLinks * 10)
    console.log(JSON.stringify({ relinkedSpend: spend(during), retrySpend: spend(after) }))
  }
  if (serverError) throw serverError
} finally {
  server.closeAllConnections()
  server.close()
  await db.close()
}
