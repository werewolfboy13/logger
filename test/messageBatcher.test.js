const test = require('node:test')
const assert = require('node:assert/strict')

// The module builds a default batcher on load, which needs these. No connection is made.
process.env.AES_KEY = process.env.AES_KEY || 'test-key'
const { createBatcher } = require('../src/db/messageBatcher')

function fakePool () {
  const queries = []
  let released = 0
  return {
    queries,
    released: () => released,
    getPostgresClient: async () => ({
      query: async sql => { queries.push(sql) },
      release: () => { released++ }
    })
  }
}

const aes = { encrypt: s => `enc(${s})`, decrypt: s => s.replace(/^enc\((.*)\)$/, '$1') }
const row = id => [id, 'author', 'enc(hello)', '', new Date(0).toISOString()]

test('writes a batch when it fills, and only that many rows', async () => {
  const pool = fakePool()
  const b = createBatcher({ pool, aes, size: '2' })
  await b.addItem(row('1'))
  assert.equal(pool.queries.length, 0)
  await b.addItem(row('2'))
  assert.equal(pool.queries.length, 1)
  assert.equal(b.size(), 0)
  assert.equal(pool.released(), 1)
})

test('an unset batch size falls back to 1000 instead of never draining', async () => {
  const pool = fakePool()
  const b = createBatcher({ pool, aes, size: undefined })
  assert.equal(b.batchSize, 1000)
  await b.addItem(row('1'))
  await b.submitBatch()
  assert.equal(b.size(), 0)
  assert.equal(pool.queries.length, 1)
})

test('flush writes everything buffered, in batches', async () => {
  const pool = fakePool()
  const b = createBatcher({ pool, aes, size: '2' })
  b.addItem(row('1'))
  // Five rows with a batch size of 2: two batches are written as the batch fills, the rest by flush.
  for (const id of ['2', '3', '4', '5']) await b.addItem(row(id))
  await b.flush()
  assert.equal(b.size(), 0)
  assert.equal(pool.queries.length, 3)
})

test('flush with nothing buffered writes nothing', async () => {
  const pool = fakePool()
  const b = createBatcher({ pool, aes, size: '10' })
  await b.flush()
  assert.equal(pool.queries.length, 0)
})

test('rows whose insert fails stay buffered, in order, for the next try', async () => {
  let fail = true
  const written = []
  const pool = {
    getPostgresClient: async () => ({
      query: async sql => { if (fail) throw new Error('db down'); written.push(sql) },
      release: () => {}
    })
  }
  const b = createBatcher({ pool, aes, size: '10' })
  for (const id of ['1', '2', '3']) await b.addItem(row(id))
  await assert.rejects(b.flush(), /db down/)
  assert.equal(b.size(), 3)
  assert.equal(b.getMessage('1').id, '1')
  fail = false
  await b.flush()
  assert.equal(b.size(), 0)
  assert.equal(written.length, 1)
  assert.ok(written[0].indexOf("'1'") < written[0].indexOf("'3'"))
})

test('flush keeps going until messages that arrive while it writes are saved too', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const queries = []
  const pool = {
    getPostgresClient: async () => ({
      query: async sql => { queries.push(sql); if (queries.length === 1) await gate },
      release: () => {}
    })
  }
  const b = createBatcher({ pool, aes, size: '10' })
  await b.addItem(row('1'))
  const flushing = b.flush()
  // Arrives while the first write is still running.
  await b.addItem(row('2'))
  release()
  await flushing
  assert.equal(b.size(), 0)
  assert.equal(queries.length, 2)
})

test('a flush while one runs joins it instead of starting another', async () => {
  const pool = fakePool()
  const b = createBatcher({ pool, aes, size: '10' })
  await b.addItem(row('1'))
  const first = b.flush()
  const second = b.flush()
  assert.equal(first, second)
  await first
  assert.equal(pool.queries.length, 1)
})

test('the connection is released even when the insert fails', async () => {
  let released = 0
  const pool = {
    getPostgresClient: async () => ({
      query: async () => { throw new Error('insert failed') },
      release: () => { released++ }
    })
  }
  const b = createBatcher({ pool, aes, size: '1' })
  await assert.rejects(b.addItem(row('1')), /insert failed/)
  assert.equal(released, 1)
})

test('buffered messages can be read and updated before they are written', async () => {
  const b = createBatcher({ pool: fakePool(), aes, size: '10' })
  await b.addItem(row('1'))
  assert.equal(b.getMessage('1').content, 'hello')
  b.updateMessage('1', 'edited')
  assert.equal(b.getMessage('1').content, 'edited')
})
