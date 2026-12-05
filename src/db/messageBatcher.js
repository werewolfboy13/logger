const format = require('pg-format')

// Messages are buffered in memory and written to Postgres in batches. flush() writes whatever is
// buffered; the bot calls it every minute and on shutdown, so a quiet server's messages do not wait
// for a full batch and a restart does not lose the buffer.
//
// When a write fails, its rows go back to the front of the buffer and full-batch writes pause for
// retryDelayMs; the timed flush retries meanwhile. The buffer holds at most maxRows: past that, during
// a long database outage, the oldest rows are dropped, with a warning.
//
// Deleted messages are forgotten (forget): dropped from the buffer and remembered for forgetMs, so a
// write that fails and puts its rows back, or a later write, can never store them again.
function createBatcher ({
  pool,
  aes,
  size,
  logger = console,
  maxRows = 100000,
  retryDelayMs = 30 * 1000,
  forgetMs = 10 * 60 * 1000,
  now = () => Date.now()
}) {
  const batchSize = Number.parseInt(size, 10) > 0 ? Number.parseInt(size, 10) : 1000
  let batch = []
  const inFlight = new Map() // running write -> its rows
  let pausedUntil = 0
  const forgotten = new Map() // message id -> remembered until

  function isForgotten (id) {
    const until = forgotten.get(id)
    if (until === undefined) return false
    if (now() < until) return true
    forgotten.delete(id)
    return false
  }

  function putBack (rows) {
    // concat, not unshift(...rows), which throws on very large arrays.
    batch = rows.filter(row => !isForgotten(row[0])).concat(batch)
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
      let failure
      try {
        poolClient = await pool.getPostgresClient()
        // Messages deleted while this write waited for a connection are left out.
        const rows = toSubmit.filter(row => !isForgotten(row[0]))
        if (rows.length) await poolClient.query(format('INSERT INTO messages (id, author_id, content, attachment_b64, ts) VALUES %L ON CONFLICT DO NOTHING', rows))
        pausedUntil = 0
        return rows.length
      } catch (e) {
        failure = e
        putBack(toSubmit)
        pausedUntil = now() + retryDelayMs
        throw e
      } finally {
        // After an error (a timeout included) the connection is discarded, not reused while busy.
        if (poolClient) poolClient.release(failure)
      }
    })()
    inFlight.set(write, toSubmit)
    write.then(() => inFlight.delete(write), () => inFlight.delete(write))
    return write
  }

  async function addItem (messageAsArray) {
    if (isForgotten(messageAsArray[0])) return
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
          await Promise.allSettled([...inFlight.keys()])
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

  // A buffered message, or one in a write that is running (it may not be in Postgres yet).
  function getMessage (messageID) {
    let message = batch.find(m => m[0] === messageID)
    for (const rows of inFlight.values()) {
      if (message) break
      message = rows.find(m => m[0] === messageID && !isForgotten(m[0]))
    }
    if (!message) return
    return {
      id: message[0],
      author_id: message[1],
      content: aes.decrypt(message[2]),
      attachment_b64: '',
      ts: Date.parse(message[4])
    }
  }

  // Changes a message's text in memory. content: already in stored form (messageText.storedContent).
  // Returns 'buffered' (the new text is what will be written), 'writing' (the row is in a write that is
  // running: changed too, so a failed write puts back the new text, but Postgres may get the old text;
  // update it there once settled()), or null (not in memory).
  function updateMessage (messageID, content) {
    const row = batch.find(m => m[0] === messageID)
    if (row) {
      row[2] = aes.encrypt(content || 'None')
      return 'buffered'
    }
    if (isForgotten(messageID)) return null
    for (const rows of inFlight.values()) {
      const writing = rows.find(m => m[0] === messageID)
      if (writing) {
        writing[2] = aes.encrypt(content || 'None')
        return 'writing'
      }
    }
    return null
  }

  // Forgets deleted messages: drops them from the buffer, and keeps any write from storing them later.
  // Writes already running are not stopped: wait for settled(), then delete them from Postgres.
  // Returns how many were dropped from the buffer.
  function forget (messageIDs) {
    const until = now() + forgetMs
    // Entries are kept in expiry order (re-forgetting moves an id to the end), so the sweep stops at the
    // first one still remembered.
    for (const [id, end] of forgotten) {
      if (now() < end) break
      forgotten.delete(id)
    }
    const ids = new Set(messageIDs)
    for (const id of ids) {
      forgotten.delete(id)
      forgotten.set(id, until)
    }
    const before = batch.length
    batch = batch.filter(m => !ids.has(m[0]))
    return before - batch.length
  }

  // Resolves once the writes running now have finished (saved, or put back in the buffer). With an id,
  // waits only for the writes holding that message, and resolves to where it is then: 'saved' (no longer
  // in memory or a write: in Postgres, or trimmed from a full buffer), 'buffered' (back in the buffer after a failed write) or 'forgotten' (deleted). That is
  // decided in the same step that saw no write holding it, so a flush cannot move it in between.
  function settled (messageID) {
    const holding = () => [...inFlight.entries()]
      .filter(([, rows]) => messageID === undefined || rows.some(m => m[0] === messageID))
      .map(([write]) => write)
    if (messageID === undefined) return Promise.allSettled(holding())
    // A failed write's rows can go straight into a new write (a flush): wait for that one too.
    return (async () => {
      for (let w = holding(); w.length; w = holding()) await Promise.allSettled(w)
      return isForgotten(messageID) ? 'forgotten' : isBuffered(messageID) ? 'buffered' : 'saved'
    })()
  }

  // Whether a message is in the buffer (not in a running write).
  function isBuffered (messageID) {
    return batch.some(m => m[0] === messageID)
  }

  return { addItem, submitBatch, flush, getMessage, updateMessage, forget, settled, isBuffered, isForgotten, size: () => batch.length, forgottenCount: () => forgotten.size, batchSize }
}

module.exports = createBatcher({
  pool: require('./clients/postgres'),
  aes: require('./aes'),
  size: process.env.MESSAGE_BATCH_SIZE
})
module.exports.createBatcher = createBatcher
