// Measure each action through response finish in the isolated Next process.
const http = require('node:http')
const fs = require('node:fs')
const emit = http.Server.prototype.emit
let active = 0
http.Server.prototype.emit = function (event, ...args) {
  const [request, response] = args
  if (event === 'request' && request.headers['next-action']) {
    const start = performance.now()
    const initialRSS = process.memoryUsage.rss()
    let peakRSS = initialRSS
    const timer = setInterval(() => {
      peakRSS = Math.max(peakRSS, process.memoryUsage.rss())
    }, 10)
    const simultaneous = ++active
    response.once('finish', () => {
      clearInterval(timer)
      --active
      const row = {
        ms: performance.now() - start,
        initialRSS,
        peakRSS: Math.max(peakRSS, process.memoryUsage.rss()),
        simultaneous,
      }
      fs.appendFileSync(process.env.BENCH_TRACE, JSON.stringify(row) + '\n')
    })
  }
  return emit.call(this, event, ...args)
}
