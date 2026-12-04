const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')

process.env.AES_KEY = process.env.AES_KEY || 'test-key'
const stub = (relative, exports) => {
  const file = require.resolve(path.join(__dirname, '..', 'src', relative))
  require.cache[file] = { id: file, filename: file, loaded: true, exports }
}

test('a server without settings gets them created from discord.js\'s guild cache', async () => {
  const rows = []
  const created = []
  stub('db/clients/postgres.js', { query: async (sql, [id]) => ({ rows: rows.filter(r => r.id === id) }) })
  stub('db/interfaces/postgres/create.js', { createGuild: async guild => { created.push(guild.id); rows.push({ id: guild.id }) } })
  global.bot = { guilds: { cache: new Map([['g1', { id: 'g1' }]]) } }
  const { getGuild } = require('../src/db/interfaces/postgres/read')
  assert.deepEqual(await getGuild('g1'), { id: 'g1' })
  assert.deepEqual(created, ['g1'])
  assert.equal(await getGuild('not-a-member'), undefined)
  delete global.bot
})
