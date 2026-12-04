const test = require('node:test')
const assert = require('node:assert/strict')
const { createShutdown } = require('../src/bot/shutdown')
const { fakeLogger } = require('./helpers')

test('runs the steps in order, then exits 0', async () => {
  const order = []
  const exits = []
  const shutdown = createShutdown({
    logger: fakeLogger(),
    exit: code => exits.push(code),
    steps: ['flush', 'discord', 'postgres', 'redis'].map(name => ({ name, run: async () => { order.push(name) } }))
  })
  assert.equal(await shutdown('SIGTERM'), 0)
  assert.deepEqual(order, ['flush', 'discord', 'postgres', 'redis'])
  assert.deepEqual(exits, [0])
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
