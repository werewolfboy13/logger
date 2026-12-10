const test = require('node:test')
const assert = require('node:assert/strict')
const { createShutdown } = require('../src/bot/shutdown')
const { fakeLogger } = require('./helpers')

test('runs the steps one after another, in order, then exits 0', async () => {
  const order = []
  const exits = []
  const tick = () => new Promise(resolve => setImmediate(resolve))
  const shutdown = createShutdown({
    logger: fakeLogger(),
    exit: code => exits.push(code),
    // Each step records its start and end; running them in parallel would interleave these.
    steps: ['discord', 'flush', 'postgres', 'redis'].map(name => ({
      name,
      run: async () => { order.push(`${name}:start`); await tick(); order.push(`${name}:end`) }
    }))
  })
  assert.equal(await shutdown('SIGTERM'), 0)
  assert.deepEqual(order, ['discord:start', 'discord:end', 'flush:start', 'flush:end', 'postgres:start', 'postgres:end', 'redis:start', 'redis:end'])
  assert.deepEqual(exits, [0])
})

test('exits with the requested code when the bot itself decides to stop', async () => {
  const exits = []
  const shutdown = createShutdown({ logger: fakeLogger(), exit: code => exits.push(code), steps: [] })
  assert.equal(await shutdown('No Discord connection', { exitCode: 1 }), 1)
  assert.deepEqual(exits, [1])
})

test('a failing step is logged, later steps still run, and the exit code is 1', async () => {
  const order = []
  const exits = []
  const logger = fakeLogger()
  const shutdown = createShutdown({
    logger,
    exit: code => exits.push(code),
    steps: [
      { name: 'flush', run: async () => { throw new Error('db down') } },
      { name: 'redis', run: async () => { order.push('redis') } }
    ]
  })
  assert.equal(await shutdown('SIGTERM'), 1)
  assert.deepEqual(order, ['redis'])
  assert.deepEqual(exits, [1])
  assert.match(logger.calls.error[0][0], /flush/)
})

test('a second signal does not start a second shutdown', async () => {
  let runs = 0
  const exits = []
  const shutdown = createShutdown({
    logger: fakeLogger(),
    exit: code => exits.push(code),
    steps: [{ name: 'flush', run: async () => { runs++ } }]
  })
  const first = shutdown('SIGTERM')
  const second = shutdown('SIGINT')
  assert.equal(first, second)
  await first
  assert.equal(runs, 1)
  assert.deepEqual(exits, [0])
})

test('a hanging step does not stop the exit: it exits 1 after the time limit', async () => {
  const exits = []
  const shutdown = createShutdown({
    logger: fakeLogger(),
    timeoutMs: 50,
    exit: code => exits.push(code),
    steps: [{ name: 'hang', run: () => new Promise(() => {}) }]
  })
  assert.equal(await shutdown('SIGTERM'), 1)
  assert.deepEqual(exits, [1])
})

const { shutdownSteps } = require('../src/bot/shutdown')

function botParts ({ redisStatus = 'ready' } = {}) {
  const calls = []
  return {
    calls,
    parts: {
      stopTimers: () => calls.push('timers'),
      client: { destroy: async () => calls.push('discord') },
      batcher: { flush: async () => calls.push('flush') },
      pgPool: { end: cb => { calls.push('postgres'); cb() } },
      redis: { status: redisStatus, quit: async () => calls.push('redis.quit'), disconnect: () => calls.push('redis.disconnect') }
    }
  }
}

test('the bot disconnects from Discord before saving buffered messages', async () => {
  const { calls, parts } = botParts()
  for (const step of shutdownSteps(parts)) await step.run()
  assert.deepEqual(calls, ['timers', 'discord', 'flush', 'flush', 'postgres', 'redis.quit'])
})

test('Redis is disconnected, not quit, when it is not connected', async () => {
  const { calls, parts } = botParts({ redisStatus: 'reconnecting' })
  for (const step of shutdownSteps(parts)) await step.run()
  assert.equal(calls.at(-1), 'redis.disconnect')
})

test('a disconnect that never finishes does not keep the buffer from being saved', async () => {
  const { calls, parts } = botParts()
  parts.client.destroy = () => new Promise(() => {})
  const steps = shutdownSteps({ ...parts, disconnectMs: 20 })
  for (const step of steps) await step.run()
  assert.deepEqual(calls, ['timers', 'flush', 'flush', 'postgres', 'redis.quit'])
})

test('saving runs a second time, and a failed first try is not an error', async () => {
  const { parts } = botParts()
  let tries = 0
  parts.batcher.flush = async () => { tries++; if (tries === 1) throw new Error('joined a failed flush') }
  const save = shutdownSteps(parts).find(s => s.name === 'save buffered messages')
  await save.run()
  assert.equal(tries, 2)
})

test('waiting logs are sent after the disconnect and before the save, within a limit', async () => {
  const { calls, parts } = botParts()
  parts.flushLogs = async () => calls.push('logs')
  for (const step of shutdownSteps(parts)) await step.run()
  assert.deepEqual(calls, ['timers', 'discord', 'logs', 'flush', 'flush', 'postgres', 'redis.quit'])

  const stuck = botParts()
  stuck.parts.flushLogs = () => new Promise(() => {})
  const run = (async () => { for (const step of shutdownSteps({ ...stuck.parts, flushLogsMs: 20 })) await step.run() })()
  let timer
  const deadline = new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('stuck sending logs')), 1000) })
  await Promise.race([run, deadline]).finally(() => clearTimeout(timer))
  assert.equal(stuck.calls.at(-1), 'redis.quit')
})

test('deleted messages still being removed finish before Postgres closes, within a limit', async () => {
  const { calls, parts } = botParts()
  parts.messageStore = { close: async () => calls.push('deletes'), pendingDeletes: () => 0 }
  for (const step of shutdownSteps(parts)) await step.run()
  assert.deepEqual(calls, ['timers', 'discord', 'deletes', 'flush', 'flush', 'postgres', 'redis.quit'])

  // Stuck, or DELETEs still failing: the step fails (logged, exit code 1), and shutdown goes on.
  const stuck = botParts()
  stuck.parts.messageStore = { close: () => new Promise(() => {}), pendingDeletes: () => 0 }
  const logger = fakeLogger()
  const exits = []
  const shutdown = createShutdown({ logger, exit: code => exits.push(code), timeoutMs: 1000, steps: shutdownSteps({ ...stuck.parts, deletesMs: 20 }) })
  assert.equal(await shutdown('SIGTERM'), 1)
  assert.deepEqual(exits, [1])
  assert.deepEqual(stuck.calls, ['timers', 'discord', 'flush', 'flush', 'postgres', 'redis.quit'], 'the later steps still ran')
  assert.match(logger.calls.error[0][0], /finish message deletes/)
  assert.match(String(logger.calls.error[0][1]), /still being removed after 20 ms/)
  assert.doesNotMatch(logger.calls.error.map(c => c[0]).join('\n'), /did not finish within/, 'not the overall time limit')

  const failing = botParts()
  failing.parts.messageStore = { close: async () => {}, pendingDeletes: () => 3 }
  await assert.rejects(shutdownSteps(failing.parts).find(s => s.name === 'finish message deletes').run(), /3 deleted message\(s\) could not be removed/)
})

test('delayed event work is finished first, while still connected, within a limit', async () => {
  const { calls, parts } = botParts()
  parts.finishDelayed = async () => calls.push('delayed')
  parts.flushLogs = async () => calls.push('logs')
  for (const step of shutdownSteps(parts)) await step.run()
  assert.deepEqual(calls, ['timers', 'delayed', 'discord', 'logs', 'flush', 'flush', 'postgres', 'redis.quit'])

  const stuck = botParts()
  stuck.parts.finishDelayed = () => new Promise(() => {})
  const run = (async () => { for (const step of shutdownSteps({ ...stuck.parts, delayedMs: 20 })) await step.run() })()
  let timer
  const deadline = new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('stuck finishing delayed work')), 1000) })
  await Promise.race([run, deadline]).finally(() => clearTimeout(timer))
  assert.deepEqual(stuck.calls, ['timers', 'discord', 'flush', 'flush', 'postgres', 'redis.quit'])
})

test('edits still being stored are waited for after the save, before Postgres closes', async () => {
  const { calls, parts } = botParts()
  parts.settleEdits = async () => calls.push('edits')
  for (const step of shutdownSteps(parts)) await step.run()
  assert.deepEqual(calls, ['timers', 'discord', 'flush', 'flush', 'edits', 'postgres', 'redis.quit'])
})

test('edits still being stored are waited for even when the save fails', async () => {
  const { calls, parts } = botParts()
  parts.batcher.flush = async () => { calls.push('flush'); throw new Error('db down') }
  parts.settleEdits = async () => calls.push('edits')
  for (const step of shutdownSteps(parts)) { try { await step.run() } catch {} } // each step runs, as in createShutdown
  assert.deepEqual(calls, ['timers', 'discord', 'flush', 'flush', 'edits', 'postgres', 'redis.quit'])
})

test('a save that fails twice fails the step, so the bot exits with code 1', async () => {
  const { parts } = botParts()
  parts.batcher.flush = async () => { throw new Error('db down') }
  const save = shutdownSteps(parts).find(s => s.name === 'save buffered messages')
  await assert.rejects(save.run(), /db down/)
})

test('started() tells whether a shutdown has begun', async () => {
  const shutdown = createShutdown({ logger: fakeLogger(), exit: () => {}, steps: [] })
  assert.equal(shutdown.started(), false)
  await shutdown('SIGTERM')
  assert.equal(shutdown.started(), true)
})
