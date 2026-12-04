const test = require('node:test')
const assert = require('node:assert/strict')
const { createChannelConfirmer, createLogChannelClearer } = require('../src/bot/modules/logChannels')
const { fakeLogger } = require('./helpers')

const apiError = code => Object.assign(new Error('api'), { code })

function setup ({ fetch = async () => { throw apiError(10003) }, clear = async () => {} } = {}) {
  let t = 0
  const calls = { fetched: 0, cleared: [] }
  const logger = fakeLogger()
  const confirm = createChannelConfirmer({
    client: { channels: { fetch: async id => { calls.fetched++; await new Promise(resolve => setImmediate(resolve)); return fetch(id) } } },
    clearLogChannel: async (...args) => { calls.cleared.push(args); return clear() },
    logger,
    retryDelayMs: 1000,
    now: () => t
  })
  return { confirm, calls, logger, advance: ms => { t += ms } }
}
const available = { id: 'g1', available: true }

test('a log channel Discord says is gone is cleared', async () => {
  const { confirm, calls } = setup()
  assert.equal(await confirm(available, 'c1'), null)
  assert.deepEqual(calls.cleared, [['g1', 'c1']])
})

test('nothing is asked while the server is unavailable', async () => {
  const { confirm, calls } = setup()
  assert.equal(await confirm({ id: 'g1', available: false }, 'c1'), null)
  assert.equal(await confirm(undefined, 'c1'), null)
  assert.equal(calls.fetched, 0)
})

test('events arriving together share one request and one clear', async () => {
  const { confirm, calls } = setup()
  await Promise.all(Array.from({ length: 20 }, () => confirm(available, 'c1')))
  assert.equal(calls.fetched, 1)
  assert.equal(calls.cleared.length, 1)
})

test('a channel that exists after all is returned', async () => {
  const channel = { id: 'c1' }
  const { confirm, calls } = setup({ fetch: async () => channel })
  assert.equal(await confirm(available, 'c1'), channel)
  assert.equal(await confirm(available, 'c1'), channel)
  assert.equal(calls.fetched, 2, 'no back-off when the channel exists')
})

for (const [what, options] of [
  ['Discord fails', { fetch: async () => { throw Object.assign(new Error('Bad Gateway'), { status: 502 }) } }],
  ['Discord answers with no channel', { fetch: async () => null }],
  ['clearing the setting fails', { clear: async () => { throw new Error('Redis down') } }]
]) {
  test(`when ${what}, the setting is kept and Discord is not asked again for a while`, async () => {
    const { confirm, calls, advance, logger } = setup(options)
    for (let i = 0; i < 5; i++) assert.equal(await confirm(available, 'c1'), null)
    assert.equal(calls.fetched, 1)
    advance(1001)
    await confirm(available, 'c1')
    assert.equal(calls.fetched, 2)
    assert.equal(logger.calls.error.length, 0)
  })
}

test('clearing a deleted log channel forgets its webhook and every event logged to it', async () => {
  const eventLogs = { guildBanAdd: 'c1', channelCreate: 'c1', messageDelete: 'c2' }
  const settings = { clearEventByID: id => { for (const k of Object.keys(eventLogs)) if (eventLogs[k] === id) eventLogs[k] = '' } }
  const deleted = []
  const dbCleared = []
  const clear = createLogChannelClearer({
    client: { guildSettingsCache: { g1: settings } },
    webhookCache: { deleteWebhook: async id => deleted.push(id) },
    clearEventByID: async (...args) => dbCleared.push(args)
  })
  await clear('g1', 'c1')
  assert.deepEqual(deleted, ['c1'])
  assert.deepEqual(dbCleared, [['g1', 'c1']])
  assert.deepEqual(eventLogs, { guildBanAdd: '', channelCreate: '', messageDelete: 'c2' })
})

test('when the database write fails, the cached settings keep the channel, so the clear is retried', async () => {
  const eventLogs = { guildBanAdd: 'c1' }
  const settings = { clearEventByID: id => { for (const k of Object.keys(eventLogs)) if (eventLogs[k] === id) eventLogs[k] = '' } }
  const clear = createLogChannelClearer({
    client: { guildSettingsCache: { g1: settings } },
    webhookCache: { deleteWebhook: async () => {} },
    clearEventByID: async () => { throw new Error('Postgres down') }
  })
  await assert.rejects(clear('g1', 'c1'), /Postgres down/)
  assert.equal(eventLogs.guildBanAdd, 'c1')
})

test('clears in one server run one at a time, so neither undoes the other', async () => {
  const order = []
  let releaseFirst
  const firstGate = new Promise(resolve => { releaseFirst = resolve })
  const clear = createLogChannelClearer({
    client: { guildSettingsCache: {} },
    webhookCache: { deleteWebhook: async () => {} },
    clearEventByID: async (guildId, channelId) => {
      order.push(`start ${guildId}/${channelId}`)
      if (channelId === 'c1') await firstGate
      order.push(`end ${guildId}/${channelId}`)
    }
  })
  const a = clear('g1', 'c1')
  const b = clear('g1', 'c2')
  const other = clear('g2', 'c9') // another server does not wait
  await other
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(order, ['start g1/c1', 'start g2/c9', 'end g2/c9'])
  releaseFirst()
  await Promise.all([a, b])
  assert.deepEqual(order.slice(3), ['end g1/c1', 'start g1/c2', 'end g1/c2'])
})

test('a failed clear does not block the next one in that server', async () => {
  let n = 0
  const clear = createLogChannelClearer({
    client: { guildSettingsCache: {} },
    webhookCache: { deleteWebhook: async () => {} },
    clearEventByID: async () => { if (++n === 1) throw new Error('db down') }
  })
  await assert.rejects(clear('g1', 'c1'), /db down/)
  await clear('g1', 'c2')
  assert.equal(n, 2)
})
