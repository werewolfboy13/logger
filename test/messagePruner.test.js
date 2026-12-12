const test = require('node:test')
const assert = require('node:assert/strict')
const { createPruner, PRUNE_SQL, DAY_MS } = require('../src/db/messagePruner')
const { fakeLogger } = require('./helpers')

test('pruneOnce deletes expired messages in batches until a partial batch ends the run', async () => {
  const queries = []
  const counts = [5, 5, 2]
  const pool = {
    query: async (sql, args) => {
      queries.push({ sql, args })
      return { rowCount: counts.shift() ?? 0 }
    }
  }
  const fixedNow = Date.UTC(2026, 11, 12, 12, 0, 0)
  const logger = fakeLogger()
  const pruner = createPruner({ pool, days: 2, batchSize: 5, now: () => fixedNow, logger })

  const deleted = await pruner.pruneOnce()
  assert.equal(deleted, 12)
  assert.equal(queries.length, 3)
  const expectedCutoff = new Date(fixedNow - 2 * DAY_MS).toISOString()
  for (const q of queries) {
    assert.equal(q.sql, PRUNE_SQL)
    assert.deepEqual(q.args, [expectedCutoff, 5])
  }
  assert.equal(logger.calls.info.length, 1)
  assert.match(logger.calls.info[0][0], /Pruned 12 stored message\(s\) older than 2 day\(s\)/)
})

test('pruneOnce does not log when nothing was deleted', async () => {
  const pool = { query: async () => ({ rowCount: 0 }) }
  const logger = fakeLogger()
  const pruner = createPruner({ pool, days: 2, logger })

  const deleted = await pruner.pruneOnce()
  assert.equal(deleted, 0)
  assert.equal(logger.calls.info.length, 0)
})

test('pruneOnce stops at maxBatches so one run cannot loop forever', async () => {
  let calls = 0
  const pool = { query: async () => { calls++; return { rowCount: 10 } } }
  const pruner = createPruner({ pool, days: 3, batchSize: 10, maxBatches: 3, logger: fakeLogger() })

  const deleted = await pruner.pruneOnce()
  assert.equal(calls, 3)
  assert.equal(deleted, 30)
})

test('concurrent pruneOnce calls share the in-flight run instead of overlapping', async () => {
  let calls = 0
  let release
  const pool = {
    query: () => {
      calls++
      return new Promise(resolve => { release = () => resolve({ rowCount: 1 }) })
    }
  }
  const pruner = createPruner({ pool, days: 2, batchSize: 5, logger: fakeLogger() })

  const first = pruner.pruneOnce()
  const second = pruner.pruneOnce()
  assert.equal(first, second)
  release()
  assert.deepEqual(await Promise.all([first, second]), [1, 1])
  assert.equal(calls, 1)
})

test('stop() halts an in-flight batch loop before starting the next batch', async () => {
  let calls = 0
  let releaseFirst
  const pool = {
    query: () => {
      calls++
      if (calls === 1) return new Promise(resolve => { releaseFirst = () => resolve({ rowCount: 5 }) })
      return Promise.resolve({ rowCount: 5 })
    }
  }
  const pruner = createPruner({ pool, days: 2, batchSize: 5, maxBatches: 10, logger: fakeLogger() })

  const run = pruner.pruneOnce()
  pruner.stop()
  releaseFirst()
  const deleted = await run
  assert.equal(deleted, 5)
  assert.equal(calls, 1)
  assert.equal(await pruner.pruneOnce(), 0)
})

test('start() runs immediately and on the interval, is idempotent, and stop() clears it', async () => {
  let calls = 0
  const pool = { query: async () => { calls++; return { rowCount: 0 } } }
  const pruner = createPruner({ pool, days: 2, intervalMs: 10, logger: fakeLogger() })

  pruner.start()
  pruner.start() // idempotent: must not schedule a second interval
  await new Promise(resolve => setTimeout(resolve, 45))
  pruner.stop()
  const afterStop = calls
  assert.ok(afterStop >= 3, `expected at least 3 runs (startup + intervals), got ${afterStop}`)
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(calls, afterStop)
})

test('stop() before start() prevents any timer or startup query from running', async () => {
  let calls = 0
  const pool = { query: async () => { calls++; return { rowCount: 0 } } }
  const pruner = createPruner({ pool, days: 2, intervalMs: 5, logger: fakeLogger() })

  pruner.stop()
  pruner.start()
  await new Promise(resolve => setTimeout(resolve, 25))
  assert.equal(calls, 0)
})

test('a database failure during a scheduled prune is logged and does not break later runs', async () => {
  let attempt = 0
  const pool = {
    query: async () => {
      attempt++
      if (attempt === 1) throw new Error('postgres down')
      return { rowCount: 3 }
    }
  }
  const logger = fakeLogger()
  const pruner = createPruner({ pool, days: 2, intervalMs: 10, logger })

  pruner.start()
  await new Promise(resolve => setTimeout(resolve, 35))
  pruner.stop()
  assert.ok(logger.calls.error.length >= 1)
  assert.match(logger.calls.error[0][0], /Pruning old stored messages failed/)
  assert.ok(attempt >= 2, 'pruner recovered on the next tick')
})
