// IPC is available only in the disposable benchmark process started with --expose-gc.
const { setImmediate: yieldTurn } = require('node:timers/promises')
const { subscribe } = require('node:diagnostics_channel')
let active = 0
let maxActions = 0
subscribe('http.server.request.start', ({ request }) => {
  if (request.headers['next-action']) maxActions = Math.max(maxActions, ++active)
})
subscribe('http.server.response.finish', ({ request }) => {
  if (request.headers['next-action']) --active
})
process.on('message', async (message) => {
  if (message !== 'collect') return
  for (let i = 0; i < 3; i++) {
    await yieldTurn()
    global.gc()
  }
  process.send({ maxActions, ...process.memoryUsage(), highWaterRSS: process.resourceUsage().maxRSS * 1024 })
})
