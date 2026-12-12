const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { setupLifecycle } = require('../src/bot/lifecycle')
const { fakeLogger } = require('./helpers')

function setup ({ flushIntervalMs = 60000, flushLogs, messageStore, pruner, settleEdits } = {}) {
  const proc = new EventEmitter()
  const exits = []
  proc.exit = code => exits.push(code)
  let flushes = 0
  let t = 0
  const parts = {
    client: { destroy: async () => {}, ws: { shards: new Map() } },
    batcher: { flush: async () => { flushes++ } },
    pgPool: { end: cb => cb() },
    redis: { status: 'ready', quit: async () => {}, disconnect: () => {} }
  }
  const life = setupLifecycle({
    ...parts,
    logger: fakeLogger(),
    flushLogs,
    messageStore,
    pruner,
    settleEdits,
    proc,
    flushIntervalMs,
    heartbeatOptions: { autoStart: false, now: () => t, maxDisconnectedMs: 100, writeFile: () => {} }
  })
  return { life, proc, exits, flushes: () => flushes, advance: ms => { t += ms } }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 20))

test('SIGTERM shuts down and exits 0; a second SIGTERM is ignored instead of killing the save', async () => {
  const { life, proc, exits } = setup()
  proc.emit('SIGTERM')
  proc.emit('SIGTERM')
  await settle()
  assert.deepEqual(exits, [0])
  assert.equal(life.shutdown.started(), true)
  // Listeners stay registered (process.on, not once), so a repeat signal never falls through to
  // Node's default handler.
  assert.equal(proc.listenerCount('SIGTERM'), 1)
})

test('SIGINT shuts down too', async () => {
  const { proc, exits } = setup()
  proc.emit('SIGINT')
  await settle()
  assert.deepEqual(exits, [0])
})

test('buffered messages are saved on a timer', async () => {
  const { life, flushes } = setup({ flushIntervalMs: 5 })
  await settle()
  clearInterval(life.flushTimer)
  assert.ok(flushes() >= 2)
})

test('failed message deletes are retried on the same timer', async () => {
  let retries = 0
  const { life } = setup({ flushIntervalMs: 5, messageStore: { retryDeletes: async () => { retries++ } } })
  await settle()
  clearInterval(life.flushTimer)
  assert.ok(retries >= 2)
})

test('SIGTERM finishes message deletes through the store, before Postgres closes', async () => {
  const proc = new EventEmitter()
  proc.exit = () => {}
  const calls = []
  setupLifecycle({
    client: { destroy: async () => {}, ws: { shards: new Map() } },
    batcher: { flush: async () => {} },
    messageStore: { retryDeletes: async () => {}, close: async () => calls.push('deletes'), pendingDeletes: () => 0 },
    pgPool: { end: cb => { calls.push('postgres'); cb() } },
    redis: { status: 'ready', quit: async () => {}, disconnect: () => {} },
    logger: fakeLogger(),
    proc,
    heartbeatOptions: { autoStart: false, now: () => 0, maxDisconnectedMs: 100, writeFile: () => {} }
  })
  proc.emit('SIGTERM')
  await settle()
  assert.deepEqual(calls, ['deletes', 'postgres'])
})

test('shutdown waits for edits still being stored', async () => {
  let settled = 0
  const { proc } = setup({ settleEdits: async () => { settled++ } })
  proc.emit('SIGTERM')
  await settle()
  assert.equal(settled, 1)
})

test('shutdown finishes delayed event work before disconnecting from Discord', async () => {
  const proc = new EventEmitter()
  proc.exit = () => {}
  const calls = []
  setupLifecycle({
    client: { destroy: async () => calls.push('discord'), ws: { shards: new Map() } },
    batcher: { flush: async () => {} },
    pgPool: { end: cb => cb() },
    redis: { status: 'ready', quit: async () => {}, disconnect: () => {} },
    logger: fakeLogger(),
    finishDelayed: async () => calls.push('delayed'),
    proc,
    heartbeatOptions: { autoStart: false, now: () => 0, maxDisconnectedMs: 100, writeFile: () => {} }
  })
  proc.emit('SIGTERM')
  await settle()
  assert.deepEqual(calls, ['delayed', 'discord'])
})

test('a dead Discord connection shuts the bot down with exit code 1', async () => {
  const { life, exits, advance } = setup()
  advance(101)
  life.heartbeat.tick()
  await settle()
  assert.deepEqual(exits, [1])
})

test('shutdown stops the message retention pruner', async () => {
  let stopped = 0
  const { proc, exits } = setup({ pruner: { stop: () => { stopped++ } } })
  proc.emit('SIGTERM')
  await settle()
  assert.equal(stopped, 1)
  assert.deepEqual(exits, [0])
})

test('shutdown sends the logs waiting to be grouped', async () => {
  let sent = 0
  const { proc, exits } = setup({ flushLogs: async () => { sent++ } })
  proc.emit('SIGTERM')
  await settle()
  assert.equal(sent, 1)
  assert.deepEqual(exits, [0])
})
