const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')

process.env.AES_KEY = process.env.AES_KEY || 'test-key'
const stub = (relative, exports) => {
  const file = require.resolve(path.join(__dirname, '..', 'src', relative))
  require.cache[file] = { id: file, filename: file, loaded: true, exports }
}
const fresh = relative => {
  const file = require.resolve(path.join(__dirname, '..', 'src', relative))
  delete require.cache[file]
  return require(file)
}

const queries = []
const batchRows = []
const batchUpdates = []
stub('db/clients/postgres.js', { query: async (sql, args) => { queries.push([sql, args]); return { rows: [] } } })
stub('db/messageBatcher.js', {
  addItem: async row => batchRows.push(row),
  updateMessage: (id, content) => { batchUpdates.push([id, content]); return id === 'buffered' ? 'buffered' : id.startsWith('writing') ? 'writing' : null },
  settled: id => { queries.push(['settled', id]); return writeDone.then(() => id === 'writing-failed' ? 'buffered' : id === 'writing-deleted' ? 'forgotten' : 'saved') }
})
let finishWrite
let writeDone = Promise.resolve()
const aes = require('../src/db/aes')
const reset = () => { queries.length = 0; batchRows.length = 0; batchUpdates.length = 0 }

test('a new message is stored escaped and encrypted, with its own time, and the message is not changed', async () => {
  reset()
  const { cacheMessage } = fresh('db/interfaces/postgres/create.js')
  const message = { id: 'm1', author: { id: 'u1' }, content: '**hi**', createdTimestamp: Date.UTC(2026, 0, 1) }
  await cacheMessage(message)
  assert.equal(message.content, '**hi**')
  const [[id, author, content, attachment, ts]] = batchRows
  assert.deepEqual([id, author, attachment, ts], ['m1', 'u1', '', '2026-01-01T00:00:00.000Z'])
  assert.equal(aes.decrypt(content), '\\*\\*hi\\*\\*')
})

test('an edit is stored the same way as a new message, in the buffer or in Postgres', async () => {
  reset()
  const { updateMessageByID } = fresh('db/interfaces/postgres/update.js')
  await updateMessageByID('buffered', '**now**')
  assert.deepEqual(batchUpdates, [['buffered', '\\*\\*now\\*\\*']])
  await updateMessageByID('saved', '**now**')
  const [[sql, [content, id]]] = queries
  assert.match(sql, /UPDATE messages SET content=\$1 WHERE id=\$2/)
  assert.equal(id, 'saved')
  assert.equal(aes.decrypt(content), '\\*\\*now\\*\\*')
})

test('an edit of a message in a running write is changed in memory, then in Postgres once that write ends', async () => {
  reset()
  writeDone = new Promise(resolve => { finishWrite = resolve })
  const { updateMessageByID } = fresh('db/interfaces/postgres/update.js')
  const updating = updateMessageByID('writing', 'now')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(batchUpdates, [['writing', 'now']])
  assert.deepEqual(queries, [['settled', 'writing']], 'no UPDATE before the write has finished')
  try {
    finishWrite()
    await updating
    assert.match(queries[1][0], /^UPDATE messages/)
    assert.equal(queries[1][1][1], 'writing')
  } finally {
    writeDone = Promise.resolve()
  }
})

test('UPDATEs of one message run in the order of the edits, and settled() waits for them', async () => {
  reset()
  const order = []
  let releaseFirst
  const firstGate = new Promise(resolve => { releaseFirst = resolve })
  stub('db/clients/postgres.js', {
    query: async (sql, [content, id]) => {
      const text = aes.decrypt(content)
      if (text === 'one') await firstGate // the first UPDATE is slow
      order.push(text)
      return { rows: [] }
    }
  })
  const { updateMessageByID } = fresh('db/interfaces/postgres/update.js')
  const a = updateMessageByID('saved', 'one')
  const b = updateMessageByID('saved', 'two')
  const other = updateMessageByID('other', 'three') // another message is not held up
  await other
  assert.deepEqual(order, ['three'])
  let settled = false
  const settling = updateMessageByID.settled().then(() => { settled = true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(settled, false)
  releaseFirst()
  try {
    await Promise.all([a, b, settling])
    assert.deepEqual(order, ['three', 'one', 'two'])
  } finally {
    stub('db/clients/postgres.js', { query: async (sql, args) => { queries.push([sql, args]); return { rows: [] } } })
  }
})

test('after the write: no UPDATE if it failed (the row is back in the buffer) or the message was deleted', async () => {
  reset()
  const { updateMessageByID } = fresh('db/interfaces/postgres/update.js')
  await updateMessageByID('writing-failed', 'now')
  await updateMessageByID('writing-deleted', 'now')
  assert.deepEqual(queries, [['settled', 'writing-failed'], ['settled', 'writing-deleted']])
})

test('several messages are read decrypted, and none is an empty list', async () => {
  const encrypted = aes.encrypt('secret')
  stub('db/clients/postgres.js', { query: async (sql, [ids]) => ({ rows: ids.includes('m1') ? [{ id: 'm1', content: encrypted, attachment_b64: '' }] : [] }) })
  const { getMessagesByIds } = fresh('db/interfaces/postgres/read.js')
  assert.deepEqual(await getMessagesByIds(['m1']), [{ id: 'm1', content: 'secret', attachment_b64: '' }])
  assert.deepEqual(await getMessagesByIds(['x']), [])
})

test('several messages are deleted in one query, and none means no query', async () => {
  const seen = []
  stub('db/clients/postgres.js', { query: async (sql, args) => { seen.push([sql, args]) } })
  const { deleteMessages } = fresh('db/interfaces/postgres/delete.js')
  await deleteMessages([])
  await deleteMessages(['a', 'b'])
  assert.deepEqual(seen, [['DELETE FROM messages WHERE id = ANY ($1)', [['a', 'b']]]])
})

test('the Postgres pool gives up on a silent database instead of waiting forever', () => {
  delete require.cache[require.resolve('../src/db/clients/postgres')]
  const { poolOptions } = require('../src/db/clients/postgres')
  assert.equal(poolOptions.connectionTimeoutMillis, 10000)
  assert.equal(poolOptions.query_timeout, 30000)
  // The server gives up first, so a timed-out statement cannot commit later.
  assert.equal(poolOptions.statement_timeout, 25000)
})

test('a failed query discards its connection instead of putting it back busy', async () => {
  const released = []
  const pgFile = require.resolve('pg')
  const realPg = require.cache[pgFile]
  require.cache[pgFile] = {
    id: pgFile,
    filename: pgFile,
    loaded: true,
    exports: {
      Pool: class {
        connect () { return { query: async () => { throw new Error('Query read timeout') }, release: err => released.push(err) } }
        on () {}
      }
    }
  }
  try {
    delete require.cache[require.resolve('../src/db/clients/postgres')]
    const pool = require('../src/db/clients/postgres')
    await assert.rejects(pool.query('SELECT 1'), /Query read timeout/)
    assert.equal(released.length, 1)
    assert.match(String(released[0]), /Query read timeout/)
  } finally {
    if (realPg) require.cache[pgFile] = realPg
    else delete require.cache[pgFile]
    delete require.cache[require.resolve('../src/db/clients/postgres')]
  }
})
