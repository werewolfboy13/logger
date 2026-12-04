const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const path = require('node:path')
const { Status } = require('discord.js')
const { startHeartbeat, isConnected } = require('../src/bot/heartbeat')
const { createClient } = require('../src/bot/client')
const { fakeLogger } = require('./helpers')

function fakeClient (...statuses) {
  return { ws: { shards: new Map(statuses.map((status, id) => [id, { status }])) } }
}

function setup (client) {
  let t = 1000
  const writes = []
  const deaths = []
  const hb = startHeartbeat({
    client,
    logger: fakeLogger(),
    file: '/tmp/test-heartbeat',
    maxDisconnectedMs: 300,
    now: () => t,
    writeFile: (file, data) => writes.push([file, data]),
    onDead: () => deaths.push(t),
    autoStart: false
  })
  return { hb, writes, deaths, advance: ms => { t += ms } }
}

test('connected only when there are shards and every one is ready', () => {
  assert.equal(isConnected(fakeClient()), false)
  assert.equal(isConnected(fakeClient(Status.Ready)), true)
  assert.equal(isConnected(fakeClient(Status.Ready, Status.Ready)), true)
  assert.equal(isConnected(fakeClient(Status.Ready, Status.Reconnecting)), false)
  assert.equal(isConnected(fakeClient(Status.Disconnected)), false)
})

test('a destroyed client is never connected, even with a ready shard', () => {
  const client = fakeClient(Status.Ready)
  client.ws.destroyed = true
  assert.equal(isConnected(client), false)
})

test('writes the time while connected', () => {
  const { hb, writes, advance } = setup(fakeClient(Status.Ready))
  advance(10)
  hb.tick()
  assert.deepEqual(writes, [['/tmp/test-heartbeat', '1010']])
})

test('does not write while a shard is down', () => {
  const { hb, writes } = setup(fakeClient(Status.Ready, Status.Reconnecting))
  hb.tick()
  assert.deepEqual(writes, [])
})

test('reports death once, after being disconnected longer than the limit', () => {
  const client = fakeClient(Status.Ready)
  const { hb, deaths, advance } = setup(client)
  hb.tick()
  client.ws.shards.get(0).status = Status.Disconnected
  advance(300)
  hb.tick()
  assert.deepEqual(deaths, [])
  advance(1)
  hb.tick()
  hb.tick()
  assert.equal(deaths.length, 1)
})

test('gives the bot the limit to log in first', () => {
  const { hb, deaths, advance } = setup(fakeClient())
  advance(299)
  hb.tick()
  assert.deepEqual(deaths, [])
  advance(2)
  hb.tick()
  assert.equal(deaths.length, 1)
})

// Drives a real discord.js client through its own gateway event handlers, with a fake socket and no
// network, to prove the heartbeat sees what the real client reports (client.ws.status never leaves
// Ready, so only the shards tell).
test('with a real client: a lost connection after the first ready is noticed', async () => {
  const WebSocketShard = require(path.join(require.resolve('discord.js'), '..', 'client', 'websocket', 'WebSocketShard.js'))
  const client = createClient()
  const ws = client.ws
  const socket = new EventEmitter()
  socket.destroy = async () => {}
  ws._ws = socket
  ws.attachEvents()
  ws.totalShards = 1
  const shard = new WebSocketShard(ws, 0)
  ws.shards.set(0, shard)
  shard.on('allReady', unavailable => { client.emit('shardReady', 0, unavailable); ws.checkShardsReady() })
  client.on('error', () => {})

  const { hb, writes, deaths, advance } = setup(client)

  socket.emit('ready', { data: { guilds: [] }, shardId: 0 })
  socket.emit('dispatch', { data: { t: 'READY', s: 1, op: 0, d: { user: { id: '1', username: 'bot', discriminator: '0', bot: true }, guilds: [], application: { id: '1', flags: 0 } } }, shardId: 0 })
  hb.tick()
  assert.equal(writes.length, 1, 'connected after READY')

  // A recoverable drop (1006): discord.js reconnects (Connecting), then resumes (Resuming, Ready).
  socket.emit('closed', { code: 1006, shardId: 0 })
  hb.tick()
  assert.equal(writes.length, 1, 'no heartbeat while reconnecting')
  socket.emit('hello', { shardId: 0 })
  hb.tick()
  assert.equal(writes.length, 1, 'no heartbeat while resuming or identifying')
  socket.emit('resumed', { shardId: 0 })
  hb.tick()
  assert.equal(writes.length, 2, 'heartbeat again once resumed')

  // Discord closes the connection for good (4004: token reset).
  socket.emit('closed', { code: 4004, shardId: 0 })
  hb.tick()
  assert.equal(writes.length, 2, 'no heartbeat once the shard is down')
  advance(301)
  hb.tick()
  assert.equal(deaths.length, 1, 'death reported after the limit')

  await client.destroy()
})

test('with a real client: a connection after destroy (a failed login) does not count', async () => {
  // When login() fails, discord.js destroys the client, but the gateway library can still reconnect
  // and reach READY. That client has no token, so it must not look healthy.
  const WebSocketShard = require(path.join(require.resolve('discord.js'), '..', 'client', 'websocket', 'WebSocketShard.js'))
  const client = createClient()
  const ws = client.ws
  const socket = new EventEmitter()
  socket.destroy = async () => {}
  ws._ws = socket
  ws.attachEvents()
  ws.totalShards = 1
  const shard = new WebSocketShard(ws, 0)
  ws.shards.set(0, shard)
  client.on('error', () => {})
  await client.destroy()

  const { hb, writes } = setup(client)
  socket.emit('ready', { data: { guilds: [] }, shardId: 0 })
  socket.emit('dispatch', { data: { t: 'READY', s: 1, op: 0, d: { user: { id: '1', username: 'bot', discriminator: '0', bot: true }, guilds: [], application: { id: '1', flags: 0 } } }, shardId: 0 })
  assert.equal(shard.status, Status.Ready, 'the shard does reach READY after destroy')
  hb.tick()
  assert.equal(writes.length, 0)
})
