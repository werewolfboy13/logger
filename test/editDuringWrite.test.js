// The real batcher and update.js, fake connections: an edit made while its message's write runs.
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
process.env.AES_KEY = process.env.AES_KEY || 'test-key'
const src = relative => require.resolve(path.join(__dirname, '..', 'src', relative))
const stub = (relative, exports) => { const file = src(relative); require.cache[file] = { id: file, filename: file, loaded: true, exports } }
const fresh = relative => { delete require.cache[src(relative)]; return require(src(relative)) }
stub('bot/utils/cacheGuild.js', async () => {})
stub('db/interfaces/postgres/read.js', { getGuild: async () => ({}) })
const aes = require('../src/db/aes')
const { createBatcher } = require('../src/db/messageBatcher')
const tick = () => new Promise(resolve => setImmediate(resolve))
const row = id => [id, 'author', aes.encrypt('old'), '', new Date(0).toISOString()]

test('an edit sends no UPDATE while a new write holds its row after a failed one', async () => {
  const inserts = [] // [sql, settle]
  const pool = { getPostgresClient: async () => ({ query: sql => new Promise((resolve, reject) => inserts.push({ sql, resolve, reject })), release () {} }) }
  const b = createBatcher({ pool, aes, size: '100', logger: { warn () {}, error () {} } })
  const updates = []
  stub('db/messageBatcher.js', b)
  stub('db/clients/postgres.js', { query: async (sql, [content, id]) => { updates.push([id, aes.decrypt(content)]) } })
  const { updateMessageByID } = fresh('db/interfaces/postgres/update.js')
  await b.addItem(row('1'))
  const first = b.submitBatch().catch(() => {})
  await tick()
  const editing = updateMessageByID('1', 'new') // waits for row 1's write
  await tick() // the edit is waiting before the timed flush starts
  const flushing = b.flush().catch(() => {})
  inserts[0].reject(new Error('db down')) // fails: the flush puts row 1 straight into a new write
  await first
  for (let i = 0; i < 5; i++) await tick()
  assert.equal(inserts.length, 2, 'the flush started a new write')
  assert.deepEqual(updates, [], 'no UPDATE while the new write holds the row')
  inserts[1].resolve()
  await Promise.all([editing, flushing])
  assert.deepEqual(updates, [], 'the row was back in the buffer when its write ended: no UPDATE')
})
