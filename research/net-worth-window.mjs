// Run from the project root: node research/net-worth-window.mjs
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { compileFunction } from 'node:vm'
import { setTimeout as delay } from 'node:timers/promises'
import { build } from 'esbuild'
import { openNetWorthDatabase, seedDailyHistory } from '../tests/fixtures/net-worth-db.mjs'

const user = 'waterfall-fixture'
const start = '2026-12-01'
const end = '2026-12-26'

// Compile the checkout's server actions and its ssr/client. Only Clerk is replaced.
const compiled = await build({
  stdin: {
    contents: "export { getNetWorthHistory } from './lib/balances'",
    resolveDir: process.cwd(),
  },
  bundle: true, write: false, platform: 'node', format: 'cjs',
  external: ['@supabase/supabase-js', 'date-fns', 'clsx', 'tailwind-merge'],
  plugins: [{
    name: 'local-clerk',
    setup(plugin) {
      plugin.onResolve({ filter: /^@clerk\/nextjs\/server$/ }, () => ({ path: 'clerk', namespace: 'fixture' }))
      plugin.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
        contents: `export async function auth() { return { userId: '${user}', getToken: async () => 'fixture' } }`,
      }))
    },
  }],
})
const actions = { exports: {} }
compileFunction(compiled.outputFiles[0].text, ['module', 'exports', 'require'])(
  actions, actions.exports, createRequire(import.meta.url),
)
const { getNetWorthHistory } = actions.exports

const args = [start, end, 'daily']
const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]
async function timed(run) {
  const since = performance.now()
  await run()
  return performance.now() - since
}

async function measure(size, accounts, days) {
  const db = await openNetWorthDatabase()
  async function payload() {
    const { rows } = await db.query('select public.get_net_worth_history($1, $2, $3)::text as points', args)
    return rows[0].points
  }
  let http
  try {
    await seedDailyHistory(db, accounts, days)
    await db.exec(`set role authenticated; set request.jwt.claims = '{"sub":"waterfall-fixture"}'`)
    const body = await payload()
    const expected = JSON.parse(body)
    assert.equal(expected.length, 26)
    if (process.env.REFERENCE_FILE) {
      const before = JSON.parse(await readFile(process.env.REFERENCE_FILE, 'utf8'))
      assert.deepEqual(expected, before[size])
    }
    const times = []
    for (let i = 0; i < 9; i++) times.push(await timed(payload))
    console.log(size, 'warm PGlite RPC median ms', median(times).toFixed(2))
    if (process.env.EXPLAIN) {
      const { rows } = await db.query("select prosrc from pg_proc where oid = 'public.get_net_worth_history(date,date,text)'::regprocedure")
      const sql = rows[0].prosrc.replaceAll('p_start', '$1::date').replaceAll('p_end', '$2::date').replaceAll('p_granularity', '$3::text')
      const plan = await db.query('explain (analyze, buffers) ' + sql, args)
      console.log(plan.rows.map(r => r['QUERY PLAN']).join('\n'))
    }

    let calls = 0
    let bytes = 0
    let latency = 0
    let drop = null
    let executeSQL = false
    http = createServer(async (req, res) => {
      calls++
      try {
        assert.equal(req.url, '/rest/v1/rpc/get_net_worth_history')
        assert.equal(req.method, 'POST')
        assert.equal(req.headers.authorization, 'Bearer fixture')
        let request = ''
        for await (const chunk of req) request += chunk
        assert.deepEqual(JSON.parse(request), { p_start: start, p_end: end, p_granularity: 'daily' })
        const response = executeSQL ? await payload() : body
        await delay(latency)
        if (drop === 'socket') return req.socket.destroy()
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(response) })
        if (drop === 'partial') {
          const prefix = response.slice(0, Math.floor(response.length / 2))
          bytes += Buffer.byteLength(prefix)
          res.write(prefix)
          await delay(5)
          return req.socket.destroy()
        }
        bytes += Buffer.byteLength(response)
        res.end(response)
      } catch (error) {
        res.writeHead(500).end(String(error))
      }
    })
    http.listen(0, '127.0.0.1')
    await once(http, 'listening')
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:' + http.address().port
    process.env.NEXT_PUBLIC_SUPABASE_KEY = 'fixture'
    const read = async () => assert.deepEqual(await getNetWorthHistory(start, end), expected)
    await read()
    for (executeSQL of [false, true]) {
      for (latency of [2, 40]) {
        const times = []
        calls = bytes = 0
        for (let i = 0; i < 3; i++) times.push(await timed(read))
        assert.equal(calls, 3)
        console.log({ size, executeSQL, latency, callsPerRead: calls / 3, responseBytes: bytes / 3, ms: +median(times).toFixed(2) })
      }
    }
    for (const failure of ['socket', 'partial']) {
      drop = failure
      calls = bytes = 0
      const failureMs = await timed(() => assert.rejects(read, err => /fetch failed|terminated/i.test(err.message)))
      assert.equal(calls, 1)
      assert.equal(bytes, failure === 'socket' ? 0 : Math.floor(Buffer.byteLength(body) / 2))
      drop = null
      await read()
      assert.equal(calls, 2)
      console.log(size, failure, 'dropped RPC ms', failureMs.toFixed(2), 'retry matched every point')
    }
  } finally {
    http?.closeAllConnections()
    http?.close()
    await db.close()
  }
}

await measure('normal', 5, 90)
await measure('huge', 25, 2000)
