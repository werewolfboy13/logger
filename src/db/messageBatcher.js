const format = require('pg-format')

// Messages are buffered in memory and written to Postgres in batches. flush() writes whatever is
// buffered; the bot calls it every minute and on shutdown, so a quiet server's messages do not wait
// for a full batch and a restart does not lose the buffer.
function createBatcher ({ pool, aes, size }) {
  const batchSize = Number.parseInt(size, 10) > 0 ? Number.parseInt(size, 10) : 1000
  const batch = []

  async function submitBatch () {
    // Upstream spliced MESSAGE_BATCH_SIZE straight from the environment, which removed nothing when
    // it was unset, so the buffer never drained.
    const toSubmit = batch.splice(0, batchSize)
    if (toSubmit.length === 0) return 0
    let poolClient
    try {
      poolClient = await pool.getPostgresClient()
      await poolClient.query(format('INSERT INTO messages (id, author_id, content, attachment_b64, ts) VALUES %L ON CONFLICT DO NOTHING', toSubmit))
    } catch (e) {
      // Put the rows back, in front, so the next write tries them again.
      batch.unshift(...toSubmit)
      throw e
    } finally {
      if (poolClient) poolClient.release()
    }
    return toSubmit.length
  }

  async function addItem (messageAsArray) {
    batch.push(messageAsArray)
    if (batch.length >= batchSize) {
      await submitBatch()
    }
  }

  // One flush at a time: a call while one runs gets the running one.
  let flushing = null
  function flush () {
    if (!flushing) {
      flushing = (async () => {
        try {
          // Messages that arrive while a write runs are written by the next pass. A pass that writes
          // nothing ends the loop, so it can never spin forever.
          while (batch.length > 0) {
            if (await submitBatch() === 0) break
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

  function updateMessage (messageID, content) {
    for (let i = 0; i < batch.length; i++) {
      if (batch[i][0] === messageID) {
        batch[i][2] = aes.encrypt(content || 'None')
        break
      }
    }
  }

  return { addItem, submitBatch, flush, getMessage, updateMessage, size: () => batch.length, batchSize }
}

module.exports = createBatcher({
  pool: require('./clients/postgres'),
  aes: require('./aes'),
  size: process.env.MESSAGE_BATCH_SIZE
})
module.exports.createBatcher = createBatcher
