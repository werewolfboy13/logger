const test = require('node:test')
const assert = require('node:assert/strict')

process.env.AES_KEY = process.env.AES_KEY || 'test-key'
const { createBatcher } = require('../src/db/messageBatcher')
const { createMessageStore } = require('../src/bot/utils/storedMessages')

const aes = { encrypt: s => `enc(${s})`, decrypt: s => s.replace(/^enc\((.*)\)$/, '$1') }
const row = (id, ts = 0) => [id, 'author', `enc(text ${id})`, '', new Date(ts).toISOString()]

function setup ({ dbRows = [], query } = {}) {
  const deleted = []
  const batcher = createBatcher({ pool: { getPostgresClient: async () => ({ query: query ?? (async () => {}), release () {} }) }, aes, size: '100', logger: { warn () {}, error () {} } })
  const store = createMessageStore({
    batcher,
    getMessageById: async id => dbRows.find(r => r.id === id) ?? null,
    getMessagesByIds: async ids => dbRows.filter(r => ids.includes(r.id)),
    deleteMessages: async ids => deleted.push(ids)
  })
  return { store, batcher, deleted }
}

test('a message is found in the buffer first, then in Postgres', async () => {
  const { store, batcher } = setup({ dbRows: [{ id: '2', content: 'from db', ts: new Date(0) }] })
  await batcher.addItem(row('1'))
  assert.equal((await store.find('1')).content, 'text 1')
  assert.equal((await store.find('2')).content, 'from db')
  assert.equal(await store.find('3'), null)
})

test('several messages come back oldest first, the buffer\'s copy winning', async () => {
  const { store, batcher } = setup({ dbRows: [{ id: '1', content: 'old text', ts: new Date(5000) }, { id: '2', content: 'b', ts: new Date(1000) }] })
  await batcher.addItem(row('1', 5000))
  await batcher.addItem(row('3', 3000))
  const found = await store.findMany(['1', '2', '3', '4'])
  assert.deepEqual(found.map(m => m.id), ['2', '3', '1'])
  assert.equal(found[2].content, 'text 1')
})

test('forgetting removes messages from the buffer and Postgres', async () => {
  const { store, batcher, deleted } = setup()
  await batcher.addItem(row('1'))
  await batcher.addItem(row('2'))
  await store.forget(['1'])
  assert.equal(batcher.getMessage('1'), undefined)
  assert.ok(batcher.getMessage('2'))
  assert.deepEqual(deleted, [['1']])
})

test('a deleted message inside a write that fails is not put back into the buffer', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const { store, batcher, deleted } = setup({ query: async () => { await gate; throw new Error('db down') } })
  await batcher.addItem(row('1'))
  const writing = batcher.flush().catch(() => {}) // row 1 is now in a running write
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(batcher.size(), 0)
  const forgetting = store.forget(['1'])
  release() // the write fails and puts row 1 back
  await forgetting
  await writing
  assert.equal(batcher.getMessage('1'), undefined)
  assert.deepEqual(deleted, [['1']])
})

test('Postgres is cleared only after running writes finish, so a late insert is deleted too', async () => {
  const order = []
  let release
  const gate = new Promise(resolve => { release = resolve })
  const { store, batcher } = setup({ query: async () => { await gate; order.push('insert') } })
  await batcher.addItem(row('1'))
  const writing = batcher.flush()
  await new Promise(resolve => setImmediate(resolve))
  const forgetting = store.forget(['1']).then(() => order.push('forgotten'))
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(order, [])
  release()
  await forgetting
  await writing
  assert.deepEqual(order, ['insert', 'forgotten'])
})

test('a forgotten message put back by a failed write is not stored by the flush that is still running', async () => {
  const inserts = []
  let calls = 0
  let release
  const gate = new Promise(resolve => { release = resolve })
  const { store, batcher, deleted } = setup({
    query: async sql => {
      calls++
      if (calls === 1) { await gate; throw new Error('db down') }
      inserts.push(sql)
    }
  })
  await batcher.addItem(row('1'))
  await batcher.addItem(row('2'))
  const writing = batcher.flush().catch(() => {})
  await new Promise(resolve => setImmediate(resolve))
  const forgetting = store.forget(['1'])
  release()
  await forgetting
  await writing
  await batcher.flush()
  assert.deepEqual(deleted, [['1']])
  for (const sql of inserts) assert.doesNotMatch(sql, /'1'/)
})

test('messages are forgotten even when they were not found anywhere', async () => {
  const { store, deleted } = setup()
  await store.forget(['never-seen'])
  assert.deepEqual(deleted, [['never-seen']])
})
