const test = require('node:test')
const assert = require('node:assert/strict')
const { Collection, AuditLogEvent, PermissionFlagsBits } = require('discord.js')
const { fakeLogger } = require('./helpers')
const { findAuditEntry, changeOf } = require('../src/bot/utils/auditLog')
const { createInviteCache, findUsedInvite, parseUses } = require('../src/bot/modules/invitecache')

// audit log helper

const entry = (id, extra = {}) => ({ id, action: AuditLogEvent.MemberBanAdd, targetId: 'u1', createdTimestamp: 1000, executor: { id: 'mod' }, changes: [], ...extra })
function guildWith (entries, { canView = true, fail } = {}) {
  const calls = []
  return {
    id: 'g1',
    calls,
    members: { me: { permissions: { has: flag => flag === PermissionFlagsBits.ViewAuditLog ? canView : true } } },
    fetchAuditLogs: async opts => {
      calls.push(opts)
      if (fail) throw fail
      return { entries: new Collection(entries.map(e => [e.id, e])) }
    }
  }
}

test('findAuditEntry returns the newest recent entry of the type for the target', async () => {
  const guild = guildWith([
    entry('a', { targetId: 'u2' }),
    entry('b', { action: AuditLogEvent.MemberBanRemove }),
    entry('c', { createdTimestamp: 1000 - 60001 }),
    entry('d'),
    entry('e')
  ])
  const found = await findAuditEntry(guild, { type: AuditLogEvent.MemberBanAdd, targetId: 'u1', maxAgeMs: 60000, since: 1000 })
  assert.equal(found.id, 'd')
  assert.deepEqual(guild.calls, [{ type: AuditLogEvent.MemberBanAdd, limit: 25 }])
})

test('findAuditEntry: entries older than the window, another target or failing matches() are not used', async () => {
  const guild = guildWith([entry('old', { createdTimestamp: 0 })])
  assert.equal(await findAuditEntry(guild, { type: AuditLogEvent.MemberBanAdd, targetId: 'u1', maxAgeMs: 999, since: 1000 }), null)
  assert.equal((await findAuditEntry(guild, { type: AuditLogEvent.MemberBanAdd, targetId: 'u1', maxAgeMs: 1000, since: 1000 })).id, 'old')
  assert.equal(await findAuditEntry(guild, { type: AuditLogEvent.MemberBanAdd, targetId: 'u9', maxAgeMs: 5000, since: 1000 }), null)
  assert.equal(await findAuditEntry(guild, { targetId: 'u1', maxAgeMs: 5000, since: 1000, matches: () => false }), null)
  assert.equal((await findAuditEntry(guild, { targetId: 'u1', maxAgeMs: 5000, since: 1000 })).id, 'old', 'no type: any type')
})

test('findAuditEntry: a failed fetch gives null and a warning; no permission gives null without fetching', async () => {
  const logger = fakeLogger()
  const failing = guildWith([], { fail: Object.assign(new Error('Missing Access'), { code: 50001 }) })
  assert.equal(await findAuditEntry(failing, { type: 22, targetId: 'u1', maxAgeMs: 1, since: 0 }, logger), null)
  assert.match(logger.calls.warn[0][0], /audit log of g1 failed: 50001 Missing Access/)

  const blind = guildWith([entry('a')], { canView: false })
  assert.equal(await findAuditEntry(blind, { type: AuditLogEvent.MemberBanAdd, targetId: 'u1', maxAgeMs: 5000, since: 1000 }, logger), null)
  assert.equal(blind.calls.length, 0)
  assert.equal(logger.calls.warn.length, 1)
})

test('changeOf finds a change by key', () => {
  const e = { changes: [{ key: '$add', new: [{ id: 'r1' }] }] }
  assert.deepEqual(changeOf(e, '$add').new, [{ id: 'r1' }])
  assert.equal(changeOf(e, '$remove'), undefined)
  assert.equal(changeOf(null, '$add'), undefined)
})

// invite cache

const aes = {
  encrypt: s => `E:${s}`,
  decrypt: s => { if (!String(s).startsWith('E:')) throw new Error('bad'); return s.slice(2) }
}
function fakeRedis () {
  const data = new Map()
  return {
    data,
    get: async k => data.get(k) ?? null,
    set: async (k, v, ex, ttl) => { assert.equal(ex, 'EX'); assert.ok(ttl > 0); data.set(k, v) },
    del: async k => { data.delete(k) }
  }
}
const djsInvite = (code, uses, maxUses = 0, channelId = 'c1') => ({ code, uses, maxUses, channelId, channel: { id: channelId } })

test('the invite cache stores codes encrypted, in the linvites- format', async () => {
  const redis = fakeRedis()
  const cache = createInviteCache({ redis, aes })
  await cache.cacheInvitesWhole('g1', [djsInvite('abc', 3, 10), djsInvite('def', 0)].map(i => cache.formatInvite(i, false)))
  assert.deepEqual(JSON.parse(redis.data.get('linvites-g1')), [
    { code: 'E:abc', channel: 'c1', uses: '3/10' },
    { code: 'E:def', channel: 'c1', uses: '0' }
  ])
  assert.deepEqual(await cache.getCachedInvites('g1'), [
    { code: 'abc', channel: 'c1', uses: '3/10' },
    { code: 'def', channel: 'c1', uses: '0' }
  ])
})

test('deleting an invite keeps the other codes as they were', async () => {
  const redis = fakeRedis()
  const cache = createInviteCache({ redis, aes })
  await cache.cacheInvitesWhole('g1', [djsInvite('abc', 1), djsInvite('def', 2), djsInvite('ghi', 3)])
  await cache.deleteInvite('g1', 'def')
  assert.deepEqual((await cache.getCachedInvites('g1')).map(i => i.code), ['abc', 'ghi'])
  await cache.deleteInvite('g1', 'nope')
  assert.deepEqual((await cache.getCachedInvites('g1')).map(i => i.code), ['abc', 'ghi'])
})

test('inserting an invite keeps the channels of the cached ones and replaces the same code', async () => {
  const redis = fakeRedis()
  const cache = createInviteCache({ redis, aes })
  await cache.cacheInvitesWhole('g1', [djsInvite('abc', 1, 0, 'c7')])
  await cache.insertInvite('g1', djsInvite('new', 0, 5, 'c8'))
  await cache.insertInvite('g1', djsInvite('new', 0, 9, 'c8'))
  assert.deepEqual(await cache.getCachedInvites('g1'), [
    { code: 'abc', channel: 'c7', uses: '1' },
    { code: 'new', channel: 'c8', uses: '0/9' }
  ])
})

test('a cache that cannot be read counts as empty', async () => {
  const redis = fakeRedis()
  const cache = createInviteCache({ redis, aes })
  redis.data.set('linvites-g1', JSON.stringify([{ code: 'plain', channel: 'c1', uses: '1' }]))
  assert.deepEqual(await cache.getCachedInvites('g1'), [])
  redis.data.set('linvites-g1', '{not json')
  assert.deepEqual(await cache.getCachedInvites('g1'), [])
  await cache.deleteInvites('g1')
  assert.equal(redis.data.has('linvites-g1'), false)
})

test('parseUses reads both formats', () => {
  assert.deepEqual(parseUses('3/10'), { uses: 3, max: 10 })
  assert.deepEqual(parseUses('7'), { uses: 7, max: 0 })
  assert.deepEqual(parseUses(undefined), { uses: 0, max: 0 })
})

test('findUsedInvite: the one invite whose uses went up', () => {
  const cached = [{ code: 'a', uses: '1' }, { code: 'b', uses: '4/10' }]
  assert.equal(findUsedInvite([{ code: 'a', uses: '1' }, { code: 'b', uses: '5/10' }], cached).code, 'b')
  // a new invite the cache never saw does not count, nor does a code missing from the cache
  assert.equal(findUsedInvite([{ code: 'a', uses: '2' }, { code: 'b', uses: '4/10' }, { code: 'z', uses: '9' }], cached).code, 'a')
})

test('findUsedInvite: unsure when several went up, nothing changed, or the cache is empty', () => {
  const cached = [{ code: 'a', uses: '1' }, { code: 'b', uses: '4' }]
  assert.equal(findUsedInvite([{ code: 'a', uses: '2' }, { code: 'b', uses: '5' }], cached), null)
  assert.equal(findUsedInvite([{ code: 'a', uses: '1' }, { code: 'b', uses: '4' }], cached), null)
  assert.equal(findUsedInvite([{ code: 'a', uses: '3' }], []), null)
})

test('findUsedInvite: an invite gone after its last use was the one used', () => {
  const cached = [{ code: 'a', uses: '1' }, { code: 'once', uses: '0/1' }, { code: 'big', uses: '3/10' }]
  const used = findUsedInvite([{ code: 'a', uses: '1' }, { code: 'big', uses: '3/10' }], cached)
  assert.deepEqual(used, { code: 'once', uses: '1/1' })
  // gone but not at its last use (deleted by hand): unknown
  assert.equal(findUsedInvite([{ code: 'a', uses: '1' }, { code: 'once', uses: '0/1' }], cached), null)
})
