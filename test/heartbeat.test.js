const test = require('node:test')
const assert = require('node:assert/strict')
const { Status } = require('discord.js')
const { startHeartbeat } = require('../src/bot/heartbeat')
const { fakeLogger } = require('./helpers')

function setup (status) {
  let t = 1000
  const writes = []
  const exits = []
  const client = { ws: { status } }
  const hb = startHeartbeat({
    client,
    logger: fakeLogger(),
    file: '/tmp/test-heartbeat',
    maxDisconnectedMs: 300,
    now: () => t,
    writeFile: (path, data) => writes.push([path, data]),
    exit: code => exits.push(code),
    autoStart: false
  })
  return { hb, client, writes, exits, advance: ms => { t += ms } }
}

test('writes the time while connected', () => {
  const { hb, writes, advance } = setup(Status.Ready)
  advance(10)
  hb.tick()
  assert.deepEqual(writes, [['/tmp/test-heartbeat', '1010']])
})

test('does not write while disconnected', () => {
  const { hb, writes } = setup(Status.Reconnecting)
  hb.tick()
  assert.deepEqual(writes, [])
})

test('exits 1 once disconnected for longer than the limit, and only once', () => {
  const { hb, client, exits, advance } = setup(Status.Ready)
  hb.tick()
  client.ws.status = Status.Reconnecting
  advance(300)
  hb.tick()
  assert.deepEqual(exits, [])
  advance(1)
  hb.tick()
  hb.tick()
  assert.deepEqual(exits, [1])
})

test('gives the bot the limit to log in before exiting', () => {
  const { hb, exits, advance } = setup(Status.Idle)
  advance(299)
  hb.tick()
  assert.deepEqual(exits, [])
  advance(2)
  hb.tick()
  assert.deepEqual(exits, [1])
})
