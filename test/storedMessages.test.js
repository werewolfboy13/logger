const test = require('node:test')
const assert = require('node:assert/strict')

process.env.AES_KEY = process.env.AES_KEY || 'test-key'
const { createBatcher } = require('../src/db/messageBatcher')
const { createMessageStore } = require('../src/bot/utils/storedMessages')

const aes = { encrypt: s => `enc(${s})`, decrypt: s => s.replace(/^enc\((.*)\)$/, '$1') }
const row = (id, ts = 0) => [id, 'author', `enc(text ${id})`, '', new Date(ts).toISOString()]

function setup ({ dbRows = [], query, read, remove } = {}) {
  const deleted = []
  const warnings = []
  const logger = { warn: m => warnings.push(m), error () {} }
  const batcher = createBatcher({ pool: { getPostgresClient: async () => ({ query: query ?? (async () => {}), release () {} }) }, aes, size: '100', logger })
  const store = createMessageStore({
    batcher,
    getMessageById: async id => dbRows.find(r => r.id === id) ?? null,
    getMessagesByIds: read ?? (async ids => dbRows.filter(r => ids.includes(r.id))),
    deleteMessages: async ids => { if (remove) await remove(ids); deleted.push(ids) },
    logger
  })
  return { store, batcher, deleted, warnings }
}
const tick = () => new Promise(resolve => setImmediate(resolve))

test('a message is found in the buffer first, then in Postgres', async () => {
  const { store, batcher } = setup({ dbRows: [{ id: '2', content: 'from db', ts: new Date(0) }] })
  await batcher.addItem(row('1'))
  assert.equal((await store.find('1')).content, 'text 1')
  assert.equal((await store.find('2')).content, 'from db')
  assert.equal(await store.find('3'), null)
})

test('take() returns the stored messages oldest first, the buffer\'s copy winning, and removes them', async () => {
  const { store, batcher, deleted } = setup({ dbRows: [{ id: '1', content: 'old text', ts: new Date(5000) }, { id: '2', content: 'b', ts: new Date(1000) }] })
  await batcher.addItem(row('1', 5000))
  await batcher.addItem(row('3', 3000))
  await batcher.addItem(row('5', 0))
  const found = await store.take(['1', '2', '3', '4'])
  assert.deepEqual(found.map(m => m.id), ['2', '3', '1'])
  assert.equal(found[2].content, 'text 1')
  assert.equal(batcher.getMessage('1'), undefined)
  assert.equal(batcher.getMessage('3'), undefined)
  assert.ok(batcher.getMessage('5'))
  assert.deepEqual(deleted, [['1', '2', '3', '4']])
})

test('when the server does not log them, nothing is read, but they are still removed everywhere', async () => {
  const reads = []
  const { store, batcher, deleted } = setup({ read: async ids => { reads.push(ids); return [] } })
  await batcher.addItem(row('1'))
  assert.deepEqual(await store.take(['1', 'never-seen'], async () => false), [])
  assert.deepEqual(reads, [])
  assert.equal(batcher.getMessage('1'), undefined)
  assert.deepEqual(deleted, [['1', 'never-seen']])
})

test('the buffer forgets them before take() returns, before wanted() or any read runs', async () => {
  const { store, batcher } = setup()
  await batcher.addItem(row('1'))
  let release
  const taking = store.take(['1'], () => new Promise(resolve => { release = resolve }))
  assert.equal(batcher.size(), 0) // synchronously
  await batcher.addItem(row('1')) // a late duplicate is not stored either
  assert.equal(batcher.size(), 0)
  release(true)
  assert.equal((await taking)[0].content, 'text 1')
})

test('when reading Postgres fails, buffered messages are still forgotten and deleted, and logged from the buffer', async () => {
  const inserts = []
  const { store, batcher, deleted, warnings } = setup({
    read: async () => { throw new Error('timeout exceeded when trying to connect') },
    query: async sql => inserts.push(sql)
  })
  await batcher.addItem(row('1'))
  await batcher.addItem(row('2'))
  const found = await store.take(['1', '2', '3'])
  assert.deepEqual(found.map(m => m.id), ['1', '2'])
  assert.match(warnings[0], /Reading 3 deleted message/)
  await batcher.flush() // Postgres is back
  assert.deepEqual(inserts, [])
  assert.deepEqual(deleted, [['1', '2', '3']])
})

test('when wanted() fails (settings could not load), they are still forgotten and deleted, and the error is passed on', async () => {
  const inserts = []
  const { store, batcher, deleted } = setup({ query: async sql => inserts.push(sql) })
  await batcher.addItem(row('1'))
  await assert.rejects(store.take(['1'], async () => { throw new Error('settings down') }), /settings down/)
  await batcher.flush()
  assert.deepEqual(inserts, [])
  assert.deepEqual(deleted, [['1']])
})

test('a deleted message inside a write that fails is not put back into the buffer', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const { store, batcher, deleted } = setup({ query: async () => { await gate; throw new Error('db down') } })
  await batcher.addItem(row('1'))
  const writing = batcher.flush().catch(() => {}) // row 1 is now in a running write
  await tick()
  assert.equal(batcher.size(), 0)
  const taking = store.take(['1'])
  release() // the write fails and puts row 1 back
  const found = await taking
  await writing
  assert.equal(found[0].content, 'text 1', 'a message in a running write is still found')
  assert.equal(batcher.getMessage('1'), undefined)
  assert.deepEqual(deleted, [['1']])
})

test('Postgres is cleared only after running writes finish, so a late insert is deleted too', async () => {
  const order = []
  let release
  const gate = new Promise(resolve => { release = resolve })
  const { store, batcher } = setup({ query: async () => { await gate; order.push('insert') }, remove: async () => order.push('delete') })
  await batcher.addItem(row('1'))
  const writing = batcher.flush()
  await tick()
  const taking = store.take(['1'])
  await tick()
  assert.deepEqual(order, [])
  release()
  await taking
  await writing
  assert.deepEqual(order, ['insert', 'delete'])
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
  await tick()
  const taking = store.take(['1'])
  release()
  await taking
  await writing
  await batcher.flush()
  assert.deepEqual(deleted, [['1']])
  for (const sql of inserts) assert.doesNotMatch(sql, /'1'/)
})

test('a failed DELETE does not stop the result, and is retried later until it works', async () => {
  let failing = true
  const { store, deleted, warnings } = setup({ dbRows: [{ id: '1', content: 'x', ts: 0 }], remove: async () => { if (failing) throw new Error('db down') } })
  assert.equal((await store.take(['1'])).length, 1)
  assert.deepEqual(deleted, [])
  assert.equal(store.pendingDeletes(), 1)
  assert.match(warnings[0], /will retry/)
  await store.retryDeletes() // still down
  assert.equal(store.pendingDeletes(), 1)
  failing = false
  await store.retryDeletes()
  assert.deepEqual(deleted, [['1']])
  assert.equal(store.pendingDeletes(), 0)
  await store.retryDeletes() // nothing left to do
  assert.deepEqual(deleted, [['1']])
})

test('close() waits for removals still running, then retries failed DELETEs', async () => {
  let release
  let failing = true
  const { store, deleted } = setup({ remove: async ids => { if (ids[0] === 'a' && failing) throw new Error('down') } })
  await store.take(['a'])
  failing = false
  const taking = store.take(['b'], () => new Promise(resolve => { release = resolve }))
  let closed = false
  const closing = store.close().then(() => { closed = true })
  await tick()
  assert.equal(closed, false)
  release(false)
  await taking
  await closing
  assert.deepEqual(deleted, [['b'], ['a']])
})

test('the bot\'s store is wired to the real read and delete functions', () => {
  const path = require('node:path')
  const stub = (relative, exports) => {
    const file = require.resolve(path.join(__dirname, '..', 'src', relative))
    const real = require.cache[file]
    require.cache[file] = { id: file, filename: file, loaded: true, exports }
    return () => { if (real) require.cache[file] = real; else delete require.cache[file] }
  }
  const calls = []
  const restore = [
    stub('db/interfaces/postgres/read.js', { getMessageById: async id => calls.push(['one', id]), getMessagesByIds: async ids => { calls.push(['many', ids]); return [] } }),
    stub('db/interfaces/postgres/delete.js', { deleteMessages: async ids => calls.push(['delete', ids]), deleteMessage: async () => calls.push(['wrong']) }),
    stub('db/messageBatcher.js', { getMessage: () => undefined, forget: ids => calls.push(['forget', ids]), settled: async () => {} })
  ]
  const file = require.resolve('../src/bot/utils/storedMessages')
  delete require.cache[file]
  try {
    const store = require(file).botMessageStore()
    return Promise.all([store.find('x'), store.take(['y'])]).then(() => {
      assert.deepEqual(calls, [['one', 'x'], ['forget', ['y']], ['many', ['y']], ['delete', ['y']]])
    })
  } finally {
    restore.forEach(r => r())
    delete require.cache[file]
  }
})

test('a buffered row that does not decrypt is still forgotten and deleted', async () => {
  const batcher = createBatcher({ pool: { getPostgresClient: async () => ({ query: async () => {}, release () {} }) }, aes: { encrypt: s => s, decrypt: () => { throw new Error('bad ciphertext') } }, size: '100' })
  const deleted = []
  const store = createMessageStore({ batcher, getMessageById: async () => null, getMessagesByIds: async () => [], deleteMessages: async ids => deleted.push(ids), logger: { warn () {} } })
  await batcher.addItem(['1', 'a', 'x', '', new Date(0).toISOString()])
  let taking
  assert.doesNotThrow(() => { taking = store.take(['1']) })
  assert.deepEqual(await taking, [])
  assert.equal(batcher.size(), 0)
  assert.deepEqual(deleted, [['1']])
})
