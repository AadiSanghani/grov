const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { fork, execFileSync } = require('node:child_process')
const { once } = require('node:events')
const { setTimeout: pause } = require('node:timers/promises')
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright-core')
const { service, fixture } = require('./fixture.cjs')
const { freePort, referenceReducers, reference, verify, perform } = require('./run.cjs')

const [app, output] = process.argv.slice(2)
const routes = ['base', 'control', 'candidate']
const samples = Number(process.env.SAMPLES || 6)
const concurrency = Number(process.env.CONCURRENCY || 4)
const batches = Number(process.env.BATCHES || 1)

async function collect(next) {
  const result = once(next, 'message', { signal: AbortSignal.timeout(30000) })
  next.send('collect')
  return (await result)[0]
}

async function measure(route, browser, api, reducers, expected) {
  const port = await freePort()
  const url = 'http://127.0.0.1:' + port + '/' + route
  const next = fork(
    path.join(app, 'node_modules/next/dist/bin/next'),
    ['start', '--hostname', '127.0.0.1', '-p', String(port)],
    {
      cwd: app,
      execArgv: ['--expose-gc', '-r', path.join(__dirname, 'heap-probe.cjs')],
      env: { ...process.env, FIXTURE_URL: api.url, NEXT_TELEMETRY_DISABLED: '1' },
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    },
  )
  const stopped = once(next, 'exit')
  const pages = []
  try {
    for (let i = 0; i < 150; i++) {
      try {
        if ((await fetch(url)).ok) break
      } catch {}
      await pause(100)
    }
    for (let i = 0; i < concurrency; i++) {
      const page = await browser.newPage({ timezoneId: 'Asia/Tokyo', locale: 'en-US' })
      pages.push(page)
      await page.goto(url)
      await page.waitForFunction(() => typeof window.run === 'function')
    }
    // Load the action code on a small report. No preceding large batch or other variant.
    const warm = await api.seed(180)
    verify(await perform(pages[0]), reference(warm, reducers))
    await api.seed(25001, 'load')
    api.state.log = []
    const before = await collect(next)
    const start = performance.now()
    let screen
    for (let batch = 0; batch < batches; batch++) {
      const results = await Promise.all(pages.map((page) => perform(page)))
      for (const result of results) {
        verify(result, expected)
        const rendered = { text: result.text, labels: result.labels }
        if (screen) assert.deepEqual(rendered, screen)
        screen = rendered
      }
    }
    const elapsed = performance.now() - start
    const after = await collect(next)
    assert.ok(after.maxActions >= concurrency, 'expected overlapping action requests')
    const serviceRequests = api.state.log.length
    const serviceBytes = api.state.log.reduce((sum, page) => sum + page.bytes, 0)
    assert.equal(serviceRequests, batches * concurrency * (route === 'base' ? 27 : 28))
    return { screen, row: { route, pid: next.pid, before, after, elapsed, serviceRequests, serviceBytes } }
  } finally {
    next.kill('SIGKILL')
    await stopped
    await Promise.all(pages.map((page) => page.close()))
  }
}

async function main() {
  const api = await service()
  const browser = await chromium.launch({ headless: true })
  try {
    const reducers = await referenceReducers()
    const expected = reference(fixture(25001, 'load'), reducers)
    const sha = (ref) => execFileSync('git', ['rev-parse', ref], { encoding: 'utf8' }).trim()
    const revisions = {
      base: sha(process.env.BASE || '95755f9'),
      control: sha(process.env.CONTROL || 'ce5bace'),
      candidate: sha(process.env.CANDIDATE || 'HEAD'),
    }
    const data = {
      revisions,
      browser: browser.version(),
      node: process.version,
      concurrency,
      batches,
      samples,
      trials: [],
    }
    let screen
    for (let trial = 1; trial <= samples; trial++) {
      const offset = (trial - 1) % routes.length
      const order = routes.slice(offset).concat(routes.slice(0, offset))
      if (trial % 2 === 0) order.reverse()
      const group = {}
      for (const route of order) {
        const result = await measure(route, browser, api, reducers, expected)
        if (screen) assert.deepEqual(result.screen, screen)
        screen = result.screen
        group[route] = result.row
        data.trials.push({ trial, ...result.row })
        fs.writeFileSync(output, JSON.stringify(data, null, 2))
        console.log(
          trial,
          route,
          'peak MiB',
          Math.round(result.row.after.highWaterRSS / 2 ** 20),
          'post-GC MiB',
          Math.round(result.row.after.rss / 2 ** 20),
        )
      }
      assert.equal(group.candidate.serviceBytes, group.control.serviceBytes)
    }
  } finally {
    await browser.close()
    await api.close()
  }
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
