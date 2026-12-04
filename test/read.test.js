const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')

process.env.AES_KEY = process.env.AES_KEY || 'test-key'
const stub = (relative, exports) => {
  const file = require.resolve(path.join(__dirname, '..', 'src', relative))
  require.cache[file] = { id: file, filename: file, loaded: true, exports }
}

function setup ({ guilds = [], insertWorks = true } = {}) {
  const rows = []
  const calls = { select: 0, created: [] }
  stub('db/clients/postgres.js', { query: async (sql, [id]) => { calls.select++; return { rows: rows.filter(r => r.id === id) } } })
  stub('db/interfaces/postgres/create.js', { createGuild: async guild => { calls.created.push(guild.id); if (insertWorks) rows.push({ id: guild.id }) } })
  global.bot = { guilds: { cache: new Map(guilds.map(g => [g.id, g])) } }
  const file = require.resolve('../src/db/interfaces/postgres/read')
  delete require.cache[file]
  return { getGuild: require(file).getGuild, calls }
}

test('a server without settings gets them created from discord.js\'s guild cache', async () => {
  const { getGuild, calls } = setup({ guilds: [{ id: 'g1', available: true, ownerId: 'o1' }] })
  assert.deepEqual(await getGuild('g1'), { id: 'g1' })
  assert.deepEqual(calls.created, ['g1'])
  assert.equal(await getGuild('not-a-member'), undefined)
})

test('an unavailable server, or one whose owner is unknown, gets no settings created', async () => {
  const { getGuild, calls } = setup({ guilds: [{ id: 'g1', available: false, ownerId: 'o1' }, { id: 'g2', available: true, ownerId: null }] })
  assert.equal(await getGuild('g1'), undefined)
  assert.equal(await getGuild('g2'), undefined)
  assert.deepEqual(calls.created, [])
})

test('when creating the settings fails, it gives up instead of retrying forever', async () => {
  const { getGuild, calls } = setup({ guilds: [{ id: 'g1', available: true, ownerId: 'o1' }], insertWorks: false })
  assert.equal(await getGuild('g1'), undefined)
  assert.equal(calls.created.length, 1)
  assert.equal(calls.select, 2)
})

test('a server whose settings cannot be read or created is left uncached, without throwing', async () => {
  const { calls } = setup({ guilds: [{ id: 'g1', available: true, ownerId: 'o1' }], insertWorks: false })
  global.bot.guildSettingsCache = {}
  const cacheGuild = require('../src/bot/utils/cacheGuild')
  await cacheGuild('g1')
  assert.deepEqual(global.bot.guildSettingsCache, {})
  assert.equal(calls.created.length, 1)
})
