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
  // Wait until the first write is running, then a message arrives.
  while (queries.length === 0) await new Promise(resolve => setImmediate(resolve))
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

test('the connection is released even when the insert fails, and addItem logs instead of throwing', async () => {
  let released = 0
  const errors = []
  const pool = {
    getPostgresClient: async () => ({
      query: async () => { throw new Error('insert failed') },
      release: () => { released++ }
    })
  }
  const b = createBatcher({ pool, aes, size: '1', logger: { warn () {}, error: (...a) => errors.push(a) } })
  await b.addItem(row('1'))
  assert.equal(released, 1)
  assert.equal(errors.length, 1)
  assert.equal(b.size(), 1)
})

test('after a failed write, full-batch writes pause instead of retrying on every message', async () => {
  let t = 0
  let attempts = 0
  const pool = { getPostgresClient: async () => ({ query: async () => { attempts++; throw new Error('db down') }, release () {} }) }
  const b = createBatcher({ pool, aes, size: '2', logger: { warn () {}, error () {} }, retryDelayMs: 1000, now: () => t })
  for (let i = 0; i < 50; i++) await b.addItem(row(String(i)))
  assert.equal(attempts, 1)
  assert.equal(b.size(), 50)
  t = 1000
  await b.addItem(row('late'))
  assert.equal(attempts, 2)
})

test('during a long outage the buffer is capped, dropping the oldest rows with a warning', async () => {
  const warnings = []
  const pool = { getPostgresClient: async () => { throw new Error('db down') } }
  const b = createBatcher({ pool, aes, size: '1000', maxRows: 3, logger: { warn: m => warnings.push(m), error () {} } })
  for (const id of ['1', '2', '3', '4', '5']) await b.addItem(row(id))
  assert.equal(b.size(), 3)
  assert.equal(b.getMessage('1'), undefined)
  assert.equal(b.getMessage('5').id, '5')
  assert.ok(warnings.length >= 1)
})

test('flush waits for a write addItem already started, so its rows are not left behind', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  let calls = 0
  const pool = {
    getPostgresClient: async () => ({
      query: async () => { calls++; if (calls === 1) { await gate; throw new Error('first write failed') } },
      release () {}
    })
  }
  const b = createBatcher({ pool, aes, size: '2', logger: { warn () {}, error () {} } })
  b.addItem(row('1'))
  const adding = b.addItem(row('2')) // starts a full-batch write that will fail
  const flushing = b.flush()
  release()
  await adding
  // The failed write put its rows back; flush must not have finished before that.
  await flushing
  assert.equal(b.size(), 0)
  assert.equal(calls, 2)
})

test('buffered messages can be read and updated before they are written', async () => {
  const b = createBatcher({ pool: fakePool(), aes, size: '10' })
  await b.addItem(row('1'))
  assert.equal(b.getMessage('1').content, 'hello')
  b.updateMessage('1', 'edited')
  assert.equal(b.getMessage('1').content, 'edited')
})

// The shutdown save must also cover a write addItem started while a timed flush ran.
const { shutdownSteps } = require('../src/bot/shutdown')

const tick = () => new Promise(resolve => setImmediate(resolve))

test('the shutdown save also covers an addItem write that started during a running timed flush', async () => {
  let releaseFirst, releaseSecond
  const gate1 = new Promise(resolve => { releaseFirst = resolve })
  const gate2 = new Promise(resolve => { releaseSecond = resolve })
  let calls = 0
  const pool = {
    getPostgresClient: async () => ({
      query: async () => {
        const n = ++calls
        if (n === 1) { await gate1; return }
        if (n === 2) { await gate2; throw new Error('transient') }
      },
      release () {}
    })
  }
  const b = createBatcher({ pool, aes, size: '2', logger: { warn () {}, error () {} } })
  await b.addItem(row('1'))
  b.flush() // timed flush: write 1 (row 1)
  await tick()
  b.addItem(row('2'))
  b.addItem(row('3')) // full batch: addItem starts write 2 (rows 2, 3)
  await tick()
  const save = shutdownSteps({ stopTimers () {}, client: { destroy: async () => {} }, batcher: b, pgPool: { end: cb => cb() }, redis: { status: 'ready', quit: async () => {} } })
    .find(s => s.name === 'save buffered messages')
  const saving = save.run() // joins the running timed flush
  releaseFirst()
  await Promise.race([saving, new Promise(resolve => setTimeout(resolve, 50))])
  releaseSecond() // write 2 fails
  await saving
  await tick(); await tick()
  assert.equal(b.size(), 0)
})

test('forgotten messages are dropped from the buffer', async () => {
  const b = createBatcher({ pool: fakePool(), aes, size: '10' })
  await b.addItem(row('1'))
  await b.addItem(row('2'))
  assert.equal(b.forget(['1', 'x']), 1)
  assert.equal(b.getMessage('1'), undefined)
  assert.ok(b.getMessage('2'))
})

test('a forgotten message is not stored again: not when added, not when a failed write puts it back', async () => {
  let t = 0
  const inserted = []
  let fail = true
  let release
  const gate = new Promise(resolve => { release = resolve })
  const pool = {
    getPostgresClient: async () => ({
      query: async sql => {
        if (fail) { await gate; fail = false; throw new Error('db down') }
        inserted.push(sql)
      },
      release () {}
    })
  }
  const b = createBatcher({ pool, aes, size: '100', forgetMs: 1000, now: () => t, logger: { warn () {}, error () {} } })
  await b.addItem(row('1'))
  await b.addItem(row('2'))
  const writing = b.flush().catch(() => {}) // rows 1 and 2 in a write that will fail
  await tick()
  b.forget(['1'])
  release()
  await writing
  await b.flush()
  assert.equal(inserted.length, 1)
  assert.doesNotMatch(inserted[0], /'1'/)
  assert.match(inserted[0], /'2'/)
  await b.addItem(row('1'))
  assert.equal(b.size(), 0, 'adding a forgotten id does nothing')
  t = 1001
  await b.addItem(row('1'))
  assert.equal(b.size(), 1, 'forgetting ends after forgetMs')
})

test('a failed write discards its connection instead of reusing it', async () => {
  const released = []
  const pool = { getPostgresClient: async () => ({ query: async () => { throw new Error('timeout') }, release: err => released.push(err) }) }
  const b = createBatcher({ pool, aes, size: '1', logger: { warn () {}, error () {} } })
  await b.addItem(row('1'))
  assert.equal(released.length, 1)
  assert.match(released[0].message, /timeout/)
})

test('settled waits for the writes running now', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const pool = { getPostgresClient: async () => ({ query: async () => { await gate }, release () {} }) }
  const b = createBatcher({ pool, aes, size: '1' })
  b.addItem(row('1'))
  await tick()
  let done = false
  const waiting = b.settled().then(() => { done = true })
  await tick()
  assert.equal(done, false)
  release()
  await waiting
  assert.equal(done, true)
})

test('a message in a write that is running can still be read, unless it was forgotten', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const pool = { getPostgresClient: async () => ({ query: async () => { await gate }, release () {} }) }
  const b = createBatcher({ pool, aes, size: '100' })
  await b.addItem(row('1'))
  await b.addItem(row('2'))
  const writing = b.flush()
  await tick()
  assert.equal(b.size(), 0)
  assert.equal(b.getMessage('1').id, '1')
  b.forget(['2'])
  assert.equal(b.getMessage('2'), undefined)
  release()
  await writing
  assert.equal(b.getMessage('1'), undefined, 'gone from memory once written')
})

test('forgetting an id again keeps it remembered for the full time from then', async () => {
  let t = 0
  const b = createBatcher({ pool: fakePool(), aes, size: '100', forgetMs: 1000, now: () => t })
  b.forget(['a'])
  t = 100
  b.forget(['b'])
  t = 600
  b.forget(['a'])
  t = 1200
  b.forget(['c']) // sweeps expired entries
  assert.equal(b.forgottenCount(), 2, 'a (until 1600) and c are remembered; b expired at 1100 and was swept')
  await b.addItem(row('a'))
  await b.addItem(row('b'))
  assert.equal(b.size(), 1, 'b expired; a, forgotten again at 600, is still remembered')
  assert.ok(b.getMessage('b'))
})

test('a message forgotten while its write waits for a connection is left out of the insert', async () => {
  let connect
  const connecting = new Promise(resolve => { connect = resolve })
  const inserts = []
  const pool = { getPostgresClient: async () => { await connecting; return { query: async sql => inserts.push(sql), release () {} } } }
  const b = createBatcher({ pool, aes, size: '100' })
  await b.addItem(row('secret'))
  await b.addItem(row('other'))
  const writing = b.flush() // taken from the buffer, waiting for a connection
  await tick()
  b.forget(['secret'])
  connect()
  await writing
  assert.equal(inserts.length, 1)
  assert.doesNotMatch(inserts[0], /'secret'/)
  assert.match(inserts[0], /'other'/)

  // When every row of a write was forgotten, no query is sent at all.
  const c = createBatcher({ pool: { getPostgresClient: async () => ({ query: async sql => inserts.push(sql), release () {} }) }, aes, size: '100' })
  await c.addItem(row('x'))
  const only = c.submitBatch()
  c.forget(['x'])
  assert.equal(await only, 0)
  assert.equal(inserts.length, 1)
})

test('an edit reaches a row in a running write too, and says where the row was', async () => {
  let release
  let failNext = true
  const gate = new Promise(resolve => { release = resolve })
  const pool = { getPostgresClient: async () => ({ query: async () => { await gate; if (failNext) { failNext = false; throw new Error('db down') } }, release () {} }) }
  const b = createBatcher({ pool, aes, size: '100', logger: { warn () {}, error () {} } })
  await b.addItem(row('1'))
  assert.equal(b.updateMessage('1', 'one'), 'buffered')
  const writing = b.flush().catch(() => {})
  await tick()
  assert.equal(b.updateMessage('1', 'two'), 'writing')
  assert.equal(b.updateMessage('nope', 'x'), null)
  release() // the write fails: the row goes back with the new text
  await writing
  assert.equal(b.getMessage('1').content, 'two')
})

test('settled(id) waits only for the write holding that message', async () => {
  const gates = []
  const pool = { getPostgresClient: async () => ({ query: () => new Promise(resolve => gates.push(resolve)), release () {} }) }
  const b = createBatcher({ pool, aes, size: '100' })
  await b.addItem(row('1'))
  const first = b.submitBatch()
  await b.addItem(row('2'))
  const second = b.submitBatch()
  await tick()
  let done = false
  const waiting = b.settled('2').then(() => { done = true })
  let firstDone = false
  const waitingFirst = b.settled('1').then(() => { firstDone = true })
  gates[0]() // the write holding 1 ends: enough for 1, not for 2
  await first
  // A deadline, so a settled(1) that waits for write 2 fails instead of hanging.
  let timer
  await Promise.race([waitingFirst, new Promise(resolve => { timer = setTimeout(resolve, 200) })]).finally(() => clearTimeout(timer))
  assert.equal(firstDone, true, 'settled(1) does not wait for the write holding 2')
  assert.equal(done, false)
  gates[1]()
  await second
  await waiting
  assert.equal(done, true)
  assert.equal(b.isBuffered('2'), false)
})

test('an edit does not touch a deleted message in a running write', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const pool = { getPostgresClient: async () => ({ query: async () => { await gate }, release () {} }) }
  const b = createBatcher({ pool, aes, size: '100' })
  await b.addItem(row('1'))
  const writing = b.flush()
  await tick()
  b.forget(['1'])
  assert.equal(b.updateMessage('1', 'x'), null)
  assert.equal(b.isForgotten('1'), true)
  release()
  await writing
})

test('settled(id) also waits for a new write that took the row after a failed one', async () => {
  const gates = []
  let calls = 0
  const pool = { getPostgresClient: async () => ({ query: () => new Promise((resolve, reject) => { calls++; gates.push(calls === 1 ? reject : resolve) }), release () {} }) }
  const b = createBatcher({ pool, aes, size: '100', logger: { warn () {}, error () {} } })
  await b.addItem(row('1'))
  const first = b.submitBatch().catch(() => {})
  await tick()
  let done = false
  const waiting = b.settled('1').then(() => { done = true })
  gates[0](new Error('db down')) // fails: row 1 is put back...
  await first
  assert.equal(b.isBuffered('1'), true, 'a failed write puts the row back in the buffer')
  const second = b.submitBatch() // ...and goes straight into a new write
  await tick()
  await tick()
  assert.equal(done, false)
  gates[1]()
  await second
  await waiting
  assert.equal(done, true)
})
