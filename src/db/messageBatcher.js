const format = require('pg-format')

// Messages are buffered in memory and written to Postgres in batches. flush() writes whatever is
// buffered; the bot calls it every minute and on shutdown, so a quiet server's messages do not wait
// for a full batch and a restart does not lose the buffer.
//
// When a write fails, its rows go back to the front of the buffer and full-batch writes pause for
// retryDelayMs; the timed flush retries meanwhile. The buffer holds at most maxRows: past that, during
// a long database outage, the oldest rows are dropped, with a warning.
function createBatcher ({
  pool,
  aes,
  size,
  logger = console,
  maxRows = 100000,
  retryDelayMs = 30 * 1000,
  now = () => Date.now()
}) {
  const batchSize = Number.parseInt(size, 10) > 0 ? Number.parseInt(size, 10) : 1000
  let batch = []
  const inFlight = new Set()
  let pausedUntil = 0

  function putBack (rows) {
    // concat, not unshift(...rows), which throws on very large arrays.
    batch = rows.concat(batch)
    trim()
  }

  function trim () {
    if (batch.length > maxRows) {
      const dropped = batch.length - maxRows
      batch.splice(0, dropped)
      logger.warn(`Message buffer is full (${maxRows} rows): dropped the ${dropped} oldest. Is Postgres reachable?`)
    }
  }

  // Writes up to one batch. Returns the number of rows written.
  function submitBatch () {
    // Upstream spliced MESSAGE_BATCH_SIZE straight from the environment, which removed nothing when
    // it was unset, so the buffer never drained.
    const toSubmit = batch.splice(0, batchSize)
    if (toSubmit.length === 0) return Promise.resolve(0)
    const write = (async () => {
      let poolClient
      try {
        poolClient = await pool.getPostgresClient()
        await poolClient.query(format('INSERT INTO messages (id, author_id, content, attachment_b64, ts) VALUES %L ON CONFLICT DO NOTHING', toSubmit))
        pausedUntil = 0
        return toSubmit.length
      } catch (e) {
        putBack(toSubmit)
        pausedUntil = now() + retryDelayMs
        throw e
      } finally {
        if (poolClient) poolClient.release()
      }
    })()
    inFlight.add(write)
    write.then(() => inFlight.delete(write), () => inFlight.delete(write))
    return write
  }

  async function addItem (messageAsArray) {
    batch.push(messageAsArray)
    trim()
    if (batch.length >= batchSize && now() >= pausedUntil) {
      try {
        await submitBatch()
      } catch (e) {
        logger.error(`Saving ${batchSize} buffered messages failed, will retry:`, e)
      }
    }
  }

  // One flush at a time: a call while one runs gets the running one. A flush first waits for writes
  // already started by addItem, so their rows are either saved or back in the buffer.
  let flushing = null
  function flush () {
    if (!flushing) {
      flushing = (async () => {
        try {
          await Promise.allSettled([...inFlight])
          // Messages that arrive while a write runs are written by the next pass.
          while (batch.length > 0) {
            await submitBatch()
          }
        } finally {
          flushing = null
        }
      })()
    }
    return flushing
  }

  function getMessage (messageID) {
    const message = batch.find(m => m[0] === messageID)
    if (!message) return
    return {
      id: message[0],
      author_id: message[1],
      content: aes.decrypt(message[2]),
      attachment_b64: '',
      ts: Date.parse(message[4])
    }
  }

  // content: already in stored form (messageText.storedContent).
  function updateMessage (messageID, content) {
    for (let i = 0; i < batch.length; i++) {
      if (batch[i][0] === messageID) {
        batch[i][2] = aes.encrypt(content || 'None')
        break
      }
    }
  }

  // Drops deleted messages that are still waiting to be written, so they never reach the database.
  // Returns how many were dropped.
  function removeMessages (messageIDs) {
    const ids = new Set(messageIDs)
    const before = batch.length
    batch = batch.filter(m => !ids.has(m[0]))
    return before - batch.length
  }

  // Resolves once the writes running now have finished (saved, or put back in the buffer).
  function settled () {
    return Promise.allSettled([...inFlight])
  }

  return { addItem, submitBatch, flush, getMessage, updateMessage, removeMessages, settled, size: () => batch.length, batchSize }
}

module.exports = createBatcher({
  pool: require('./clients/postgres'),
  aes: require('./aes'),
  size: process.env.MESSAGE_BATCH_SIZE
})
module.exports.createBatcher = createBatcher
