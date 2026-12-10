const test = require('node:test')
const assert = require('node:assert/strict')
const { Collection, AuditLogEvent, PermissionFlagsBits, HTTPError } = require('discord.js')
const { fakeLogger } = require('./helpers')
const { findAuditEntry, changeOf } = require('../src/bot/utils/auditLog')
const { createInviteCache, findUsedInvite, parseUses, RECENT_DELETE_MS } = require('../src/bot/modules/invitecache')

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

test('findAuditEntry: onFail is called when the log is not read (a failed fetch, no permission), not when nothing fits', async () => {
  const calls = []
  const onFail = () => calls.push('fail')
  // As discord.js raises them: a 5xx is an HTTPError with a status and no code; a page it cannot build is
  // a plain TypeError.
  for (const fail of [
    new HTTPError(500, 'Internal Server Error', 'GET', 'https://discord.com/api/v10/guilds/g1/audit-logs', {}),
    new TypeError("Cannot read properties of undefined (reading 'reduce')")
  ]) {
    calls.length = 0
    const failing = guildWith([], { fail })
    assert.equal(fail.code, undefined)
    assert.equal(await findAuditEntry(failing, { type: 22, targetId: 'u1', maxAgeMs: 1, since: 0, onFail }, fakeLogger()), null)
    assert.deepEqual(calls, ['fail'], fail.constructor.name)
  }
  const blind = guildWith([entry('a')], { canView: false })
  assert.equal(await findAuditEntry(blind, { type: AuditLogEvent.MemberBanAdd, targetId: 'u1', maxAgeMs: 5000, since: 1000, onFail }), null)
  assert.deepEqual(calls, ['fail', 'fail'])
  const guild = guildWith([entry('a')])
  assert.equal(await findAuditEntry(guild, { type: AuditLogEvent.MemberBanAdd, targetId: 'u9', maxAgeMs: 5000, since: 1000, onFail }), null)
  assert.equal((await findAuditEntry(guild, { type: AuditLogEvent.MemberBanAdd, targetId: 'u1', maxAgeMs: 5000, since: 1000, onFail })).id, 'a')
  assert.deepEqual(calls, ['fail', 'fail'])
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
  // decrypted with another key: garbage codes, not an error
  redis.data.set('linvites-g1', JSON.stringify([{ code: 'E:\u0001\u00ff?', channel: 'c1', uses: '1' }]))
  assert.deepEqual(await cache.getCachedInvites('g1'), [])
  // the same code twice (an old bug wrote every code as the deleted one)
  redis.data.set('linvites-g1', JSON.stringify([{ code: 'E:dup', channel: 'c1', uses: '1' }, { code: 'E:dup', channel: 'c1', uses: '2' }]))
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
  assert.deepEqual(findUsedInvite([{ code: 'a', uses: '1' }, { code: 'b', uses: '5/10' }], cached), { invite: { code: 'b', uses: '5/10' }, unsure: false })
  // a new invite the cache never saw does not count, nor does a code missing from the cache
  assert.equal(findUsedInvite([{ code: 'a', uses: '2' }, { code: 'b', uses: '4/10' }, { code: 'z', uses: '9' }], cached).invite.code, 'a')
})

test('findUsedInvite: unsure when several went up; nothing when nothing changed or the cache is empty', () => {
  const cached = [{ code: 'a', uses: '1' }, { code: 'b', uses: '4' }]
  assert.deepEqual(findUsedInvite([{ code: 'a', uses: '2' }, { code: 'b', uses: '5' }], cached), { invite: null, unsure: true })
  assert.deepEqual(findUsedInvite([{ code: 'a', uses: '1' }, { code: 'b', uses: '4' }], cached), { invite: null, unsure: false })
  assert.deepEqual(findUsedInvite([{ code: 'a', uses: '3' }], []), { invite: null, unsure: false })
})

test('findUsedInvite: an invite gone at its last use counts only when Discord just said it was deleted', () => {
  const cached = [{ code: 'a', uses: '1' }, { code: 'once', uses: '0/1' }, { code: 'big', uses: '3/10' }]
  const current = [{ code: 'a', uses: '1' }, { code: 'big', uses: '3/10' }]
  assert.deepEqual(findUsedInvite(current, cached, new Set(['once'])), { invite: { code: 'once', uses: '1/1' }, unsure: false })
  // left over in the cache (a delete the bot missed, an old cache): not credited
  assert.deepEqual(findUsedInvite(current, cached, new Set()), { invite: null, unsure: false })
  assert.deepEqual(findUsedInvite(current, cached), { invite: null, unsure: false })
  // deleted but not at its last use (revoked by hand): not credited
  assert.deepEqual(findUsedInvite([{ code: 'a', uses: '1' }, { code: 'once', uses: '0/1' }], cached, new Set(['big'])), { invite: null, unsure: false })
  // two spent invites just deleted: unsure
  const two = [{ code: 'x', uses: '0/1' }, { code: 'y', uses: '1/2' }]
  assert.deepEqual(findUsedInvite([], two, new Set(['x', 'y'])), { invite: null, unsure: true })
  // one went up and one was spent: two joins, unsure
  assert.deepEqual(findUsedInvite([{ code: 'a', uses: '2' }, { code: 'big', uses: '3/10' }], cached, new Set(['once'])), { invite: null, unsure: true })
})

test('recent deletes are kept RECENT_DELETE_MS, per server', () => {
  let t = 0
  const cache = createInviteCache({ redis: fakeRedis(), aes, now: () => t })
  cache.noteDeleted('g1', 'abc')
  cache.noteDeleted('g2', 'zzz')
  t = RECENT_DELETE_MS
  assert.deepEqual([...cache.recentlyDeleted('g1')], ['abc'])
  t = RECENT_DELETE_MS + 1
  assert.deepEqual([...cache.recentlyDeleted('g1')], [])
  assert.deepEqual([...cache.recentlyDeleted('g3')], [])
})

test('changes to one server\'s invite cache run one at a time', async () => {
  const redis = fakeRedis()
  // a read returns what was there, a turn of the event loop later: unqueued changes would all read
  // the same list and the last write would drop the others
  const slow = { ...redis, get: async k => { const v = await redis.get(k); await new Promise(resolve => setImmediate(resolve)); return v } }
  const cache = createInviteCache({ redis: slow, aes })
  await cache.cacheInvitesWhole('g1', [djsInvite('keep', 0), djsInvite('d1', 0), djsInvite('d2', 0)])
  await Promise.all([
    cache.insertInvite('g1', djsInvite('i1', 0)),
    cache.insertInvite('g1', djsInvite('i2', 0)),
    cache.deleteInvite('g1', 'd1'),
    cache.deleteInvite('g1', 'd2'),
    cache.insertInvite('g1', djsInvite('i3', 0))
  ])
  assert.deepEqual((await cache.getCachedInvites('g1')).map(i => i.code).sort(), ['i1', 'i2', 'i3', 'keep'])
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(cache.queued(), 0, 'the queue empties out')
})

test('deleting a server\'s invites waits for queued changes, so none writes them back', async () => {
  const redis = fakeRedis()
  const slow = { ...redis, get: async k => { const v = await redis.get(k); await new Promise(resolve => setImmediate(resolve)); return v } }
  const cache = createInviteCache({ redis: slow, aes })
  await cache.cacheInvitesWhole('g1', [djsInvite('a', 0)])
  await Promise.all([cache.insertInvite('g1', djsInvite('b', 0)), cache.deleteInvites('g1')])
  assert.equal(redis.data.has('linvites-g1'), false)
})

test('a change queued after an earlier one finished still waits for the one running', async () => {
  const redis = fakeRedis()
  const slow = { ...redis, get: async k => { const v = await redis.get(k); await new Promise(resolve => setTimeout(resolve, 5)); return v } }
  const cache = createInviteCache({ redis: slow, aes })
  const first = cache.insertInvite('g1', djsInvite('a', 0))
  const second = cache.insertInvite('g1', djsInvite('b', 0))
  await first
  await new Promise(resolve => setImmediate(resolve)) // the second is reading now
  await Promise.all([second, cache.insertInvite('g1', djsInvite('c', 0))])
  assert.deepEqual((await cache.getCachedInvites('g1')).map(i => i.code), ['a', 'b', 'c'])
})

test('a failed change does not block the next one', async () => {
  const redis = fakeRedis()
  let fail = true
  const flaky = { ...redis, get: async k => { if (fail) { fail = false; throw new Error('redis down') } return redis.get(k) } }
  const cache = createInviteCache({ redis: flaky, aes })
  await assert.rejects(cache.insertInvite('g1', djsInvite('a', 0)), /redis down/)
  await cache.insertInvite('g1', djsInvite('b', 0))
  assert.deepEqual((await cache.getCachedInvites('g1')).map(i => i.code), ['b'])
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(cache.queued(), 0)
})
