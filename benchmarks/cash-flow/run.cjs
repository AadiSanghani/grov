const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const net = require('node:net')
const { spawn, execFileSync } = require('node:child_process')
const { setTimeout: pause } = require('node:timers/promises')
const { service } = require('./fixture.cjs')
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright-core')

const [app, output] = process.argv.slice(2)
const samples = Number(process.env.SAMPLES || 5)
const routes = ['base', 'candidate']

async function freePort() {
  const server = net.createServer()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  await new Promise((resolve) => server.close(resolve))
  return port
}

async function referenceReducers() {
  const file = path.join(app, 'reference.cjs')
  await require('esbuild').build({
    stdin: {
      contents:
        'export { buildSankeyData } from "./base/components/mermaid-sankey"; export { summarizeReport, toReportAccountMap } from "./base/lib/report-summary"',
      resolveDir: app,
    },
    absWorkingDir: app,
    outfile: file,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    tsconfig: path.join(app, 'tsconfig.json'),
  })
  return require(file)
}

function reference(fixture, reducers) {
  const deductions = Object.groupBy(fixture.deductions, (row) => row.transaction_id)
  const accounts = reducers.toReportAccountMap(fixture.accounts)
  return {
    graph: reducers.buildSankeyData(fixture.tx, accounts, deductions),
    summary: reducers.summarizeReport(fixture.tx, accounts),
  }
}

function verify(result, expected) {
  assert.equal(result.data.error, null)
  assert.deepEqual(result.data.graph, expected.graph)
  assert.deepEqual(result.data.summary, expected.summary)
}

async function perform(page, action = 'mount') {
  return page.evaluate(async (action) => {
    performance.clearResourceTimings()
    const result = await Promise.race([
      window.run(action),
      new Promise((_, reject) => setTimeout(() => reject(Error('Report timed out')), 60000)),
    ])
    // Flight can commit before Chromium publishes the final Resource Timing entry.
    const requests = () =>
      performance
        .getEntriesByType('resource')
        .filter((x) => x.initiatorType === 'fetch' && x.name === location.href)
    const count = location.pathname === '/base' ? 2 : 1
    for (let i = 0; !result.data.error && requests().length < count && i < 100; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    return {
      ...result,
      posts: requests().map((x) => ({ encoded: x.encodedBodySize, raw: x.decodedBodySize })),
    }
  }, action)
}

async function main() {
  const api = await service()
  const port = await freePort()
  const origin = 'http://127.0.0.1:' + port
  const trace = path.join(app, 'action-time.ndjson')
  fs.writeFileSync(trace, '')
  const log = fs.openSync(path.join(app, 'next-start.log'), 'w')
  const next = spawn(
    process.execPath,
    [
      '-r',
      path.join(__dirname, 'server-probe.cjs'),
      'node_modules/next/dist/bin/next',
      'start',
      '--hostname',
      '127.0.0.1',
      '-p',
      String(port),
    ],
    {
      cwd: app,
      env: { ...process.env, FIXTURE_URL: api.url, BENCH_TRACE: trace },
      stdio: ['ignore', log, log],
    },
  )
  const browser = await chromium.launch({ headless: true })
  try {
    for (let i = 0; i < 100; i++) {
      try {
        if ((await fetch(origin + '/base')).ok) break
      } catch {}
      await pause(100)
    }
    async function open(route) {
      const page = await browser.newPage({ timezoneId: 'Asia/Tokyo', locale: 'en-US' })
      await page.goto(origin + '/' + route)
      await page.waitForFunction(() => typeof window.run === 'function')
      return page
    }
    const pages = {},
      sessions = {}
    for (const route of routes) {
      pages[route] = await open(route)
      sessions[route] = await pages[route].context().newCDPSession(pages[route])
      await sessions[route].send('Network.enable')
    }
    const reducers = await referenceReducers()
    const outputData = {
      base: execFileSync('git', ['rev-parse', process.env.BASE || '95755f9'], { encoding: 'utf8' }).trim(),
      candidate: execFileSync('git', ['rev-parse', process.env.CANDIDATE || 'HEAD'], {
        encoding: 'utf8',
      }).trim(),
      browser: browser.version(),
      node: process.version,
      results: [],
      edges: [],
      concurrent: [],
    }
    const save = () => fs.writeFileSync(output, JSON.stringify(outputData, null, 2))
    function reset() {
      fs.writeFileSync(trace, '')
      api.state.log = []
    }
    function counters() {
      return {
        server: fs
          .readFileSync(trace, 'utf8')
          .trim()
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line)),
        serviceRequests: api.state.log.length,
        serviceBytes: api.state.log.reduce((sum, x) => sum + x.bytes, 0),
      }
    }
    async function profile(name) {
      for (const session of Object.values(sessions)) {
        const slow = name !== 'loopback'
        await session.send('Emulation.setCPUThrottlingRate', { rate: name === 'slow-4xCPU' ? 4 : 1 })
        await session.send('Network.emulateNetworkConditions', {
          offline: false,
          latency: slow ? 80 : 0,
          downloadThroughput: slow ? 625000 : -1,
          uploadThroughput: slow ? 187500 : -1,
        })
      }
    }
    for (const n of (process.env.SIZES || '180,25001').split(',').map(Number)) {
      const expected = reference(await api.seed(n), reducers)
      for (const network of ['loopback', 'slow', 'slow-4xCPU']) {
        await profile(network)
        for (let trial = 0; trial <= samples; trial++) {
          let screen
          for (const route of trial % 2 ? [...routes].reverse() : routes) {
            reset()
            const result = await perform(pages[route])
            verify(result, expected)
            const rendered = { text: result.text, labels: result.labels }
            if (screen) assert.deepEqual(rendered, screen)
            screen = rendered
            assert.equal(result.posts.length, route === 'base' ? 2 : 1)
            if (trial)
              outputData.results.push({
                n,
                network,
                trial,
                route,
                ms: result.ms,
                posts: result.posts,
                ...counters(),
              })
          }
          save()
        }
        console.log('Verified', n, network)
      }
    }
    await profile('loopback')
    const candidate = pages.candidate
    for (const edge of ['accounts', 'deductions']) {
      const expected = reference(await api.seed(180, edge), reducers)
      verify(await perform(candidate), expected)
      outputData.edges.push(edge)
    }
    // Exercise each database continuation and the completed Next response.
    for (const fault of ['account_types', 'transactions', 'payroll_deductions', 'lost-action', 'truncated-action']) {
      const edge = { account_types: 'accounts', payroll_deductions: 'deductions' }[fault]
      const expected = reference(await api.seed(180, edge), reducers)
      api.state.cap = fault === 'transactions' ? 100 : 1000
      const initial = await perform(candidate)
      verify(initial, expected)
      reset()
      const actionFault = fault.endsWith('-action')
      if (actionFault) {
        await candidate.route(
          '**/candidate',
          async (route) => {
            const response = await route.fetch()
            if (fault === 'lost-action') await route.abort('connectionreset')
            else
              await route.fulfill({
                contentType: 'text/x-component',
                body: (await response.body()).subarray(0, 48),
              })
          },
          { times: 1 },
        )
      } else api.state.failPage = true
      const failed = await perform(candidate, 'change')
      api.state.failPage = false
      if (!actionFault) assert.ok(api.state.log.some((x) => x.table === fault && x.dropped))
      assert.ok(failed.data.error)
      assert.equal(failed.data.loadedPeriod, initial.data.loadedPeriod)
      assert.deepEqual(failed.data.graph, initial.data.graph)
      assert.deepEqual(failed.data.summary, initial.data.summary)
      assert.match(failed.text, /Showing previously loaded data/)
      const retry = await perform(candidate, 'retry')
      verify(retry, expected)
      assert.notEqual(retry.data.loadedPeriod, initial.data.loadedPeriod)
      outputData.edges.push('drop and retry: ' + fault)
    }
    api.state.cap = 1000
    const expected = reference(await api.seed(25001, 'load'), reducers)
    const loadTabs = {}
    for (const route of routes)
      loadTabs[route] = await Promise.all(Array.from({ length: 4 }, () => open(route)))
    for (let trial = 0; trial <= samples; trial++) {
      for (const route of trial % 2 ? [...routes].reverse() : routes) {
        reset()
        const start = performance.now()
        const batch = await Promise.all(loadTabs[route].map((page) => perform(page)))
        const elapsed = performance.now() - start
        batch.forEach((result) => verify(result, expected))
        if (trial)
          outputData.concurrent.push({ route, trial, elapsed, ms: batch.map((x) => x.ms), ...counters() })
      }
    }
    save()
  } finally {
    next.kill()
    await browser.close()
    await api.close()
  }
}
module.exports = { freePort, referenceReducers, reference, verify, perform }

if (require.main === module) main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
