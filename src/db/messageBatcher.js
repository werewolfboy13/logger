const format = require('pg-format')

const INSERT_ATTACHMENT_SQL = 'INSERT INTO message_attachments (message_id, att_index, filename, content_type, data) SELECT $1, $2, $3, $4, $5 WHERE EXISTS (SELECT 1 FROM messages WHERE id = $1) ON CONFLICT (message_id, att_index) DO NOTHING'

// Messages are buffered in memory and written to Postgres in batches. flush() writes whatever is
// buffered; the bot calls it every minute and on shutdown, so a quiet server's messages do not wait
// for a full batch and a restart does not lose the buffer.
//
// When a write fails, its rows (and any encrypted image attachments) go back to the front of the
// buffer and full-batch writes pause for retryDelayMs; the timed flush retries meanwhile. The buffer
// holds at most maxRows (and at most maxAttachmentBytes of encrypted images): past that, during a
// long database outage, the oldest rows are dropped, with a warning.
//
// Deleted messages are forgotten (forget): dropped from the buffer and remembered for forgetMs, so a
// write that fails and puts its rows back, or a later write, can never store them again.
function createBatcher ({
  pool,
  aes,
  size,
  logger = console,
  maxRows = 100000,
  maxAttachmentBytes = 64 * 1024 * 1024,
  retryDelayMs = 30 * 1000,
  forgetMs = 10 * 60 * 1000,
  now = () => Date.now()
}) {
  const batchSize = Number.parseInt(size, 10) > 0 ? Number.parseInt(size, 10) : 1000
  let batch = []
  const pendingAttachments = new Map() // message id -> [{ filename, contentType, data: encryptedBuf }]
  let bufferedAttachmentBytes = 0
  const inFlight = new Map() // running write -> its rows
  const inFlightAttachments = new Map() // running write -> Map<messageId, attachments[]>
  const attaching = new Set() // active attachImages() calls, awaited by flush() before shutdown
  let pausedUntil = 0
  const forgotten = new Map() // message id -> remembered until

  const bytesOf = list => list.reduce((sum, a) => sum + (a.data?.length ?? 0), 0)

  function setPendingAttachments (id, list) {
    if (!list?.length) return
    const existing = pendingAttachments.get(id)
    if (existing) {
      bufferedAttachmentBytes -= bytesOf(existing)
      pendingAttachments.delete(id)
    }
    const sizeBytes = bytesOf(list)
    if (bufferedAttachmentBytes + sizeBytes > maxAttachmentBytes) {
      logger.warn(`Buffered image attachments exceed ${maxAttachmentBytes} bytes; dropping images for message ${id}.`)
      return
    }
    pendingAttachments.set(id, list)
    bufferedAttachmentBytes += sizeBytes
  }

  function deletePendingAttachments (id) {
    const existing = pendingAttachments.get(id)
    if (!existing) return null
    pendingAttachments.delete(id)
    bufferedAttachmentBytes -= bytesOf(existing)
    return existing
  }

  function isForgotten (id) {
    const until = forgotten.get(id)
    if (until === undefined) return false
    if (now() < until) return true
    forgotten.delete(id)
    return false
  }

  function putBack (rows, attachmentsMap) {
    // concat, not unshift(...rows), which throws on very large arrays.
    const kept = rows.filter(row => !isForgotten(row[0]))
    batch = kept.concat(batch)
    if (attachmentsMap) {
      for (const row of kept) {
        const list = attachmentsMap.get(row[0])
        if (list?.length) setPendingAttachments(row[0], list)
      }
    }
    trim()
  }

  function trim () {
    if (batch.length > maxRows) {
      const dropped = batch.length - maxRows
      const removed = batch.splice(0, dropped)
      for (const row of removed) deletePendingAttachments(row[0])
      logger.warn(`Message buffer is full (${maxRows} rows): dropped the ${dropped} oldest. Is Postgres reachable?`)
    }
  }

  // Writes up to one batch. Returns the number of rows written.
  function submitBatch () {
    // Upstream spliced MESSAGE_BATCH_SIZE straight from the environment, which removed nothing when
    // it was unset, so the buffer never drained.
    const toSubmit = batch.splice(0, batchSize)
    if (toSubmit.length === 0) return Promise.resolve(0)
    const batchAttachments = new Map()
    for (const row of toSubmit) {
      const list = deletePendingAttachments(row[0])
      if (list?.length) batchAttachments.set(row[0], list)
    }

    const write = (async () => {
      let poolClient
      let failure
      let inTx = false
      try {
        poolClient = await pool.getPostgresClient()
        // Messages deleted while this write waited for a connection are left out.
        const rows = toSubmit.filter(row => !isForgotten(row[0]))
        if (!rows.length) {
          pausedUntil = 0
          return 0
        }
        const attachmentEntries = []
        for (const row of rows) {
          const list = batchAttachments.get(row[0])
          if (list?.length) {
            for (let idx = 0; idx < list.length; idx++) {
              const att = list[idx]
              attachmentEntries.push([row[0], idx, att.filename, att.contentType, att.data])
            }
          }
        }
        const insertMessagesSql = format('INSERT INTO messages (id, author_id, content, attachment_b64, ts) VALUES %L ON CONFLICT DO NOTHING', rows)
        if (!attachmentEntries.length) {
          await poolClient.query(insertMessagesSql)
        } else {
          await poolClient.query('BEGIN')
          inTx = true
          await poolClient.query(insertMessagesSql)
          for (const params of attachmentEntries) {
            await poolClient.query(INSERT_ATTACHMENT_SQL, params)
          }
          await poolClient.query('COMMIT')
          inTx = false
        }
        pausedUntil = 0
        return rows.length
      } catch (e) {
        failure = e
        if (inTx && poolClient) {
          try { await poolClient.query('ROLLBACK') } catch {}
        }
        putBack(toSubmit, batchAttachments)
        pausedUntil = now() + retryDelayMs
        throw e
      } finally {
        // After an error (a timeout included) the connection is discarded, not reused while busy.
        if (poolClient) poolClient.release(failure)
      }
    })()
    inFlight.set(write, toSubmit)
    if (batchAttachments.size) inFlightAttachments.set(write, batchAttachments)
    const cleanup = () => {
      inFlight.delete(write)
      inFlightAttachments.delete(write)
    }
    write.then(cleanup, cleanup)
    return write
  }

  async function addItem (messageAsArray, attachments = []) {
    if (isForgotten(messageAsArray[0])) return
    batch.push(messageAsArray)
    if (attachments?.length) setPendingAttachments(messageAsArray[0], attachments)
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
          // Drain both buffered message rows and any in-flight attachImages() calls so shutdown
          // never closes Postgres while an attachment insert is still running.
          while (batch.length > 0 || attaching.size > 0) {
            while (batch.length > 0) {
              await submitBatch()
            }
            if (attaching.size > 0) {
              await Promise.allSettled([...attaching])
            }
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

  // Raw encrypted attachments held in memory for a buffered or in-flight message, or null if none.
  // Allows callers to capture them synchronously before forget() and decrypt lazily only if needed.
  function getRawAttachments (messageID) {
    if (isForgotten(messageID)) return null
    let list = pendingAttachments.get(messageID)
    if (!list) {
      for (const map of inFlightAttachments.values()) {
        list = map.get(messageID)
        if (list) break
      }
    }
    return list?.length ? list : null
  }

  function decryptAttachments (list) {
    if (!list?.length) return null
    return list.map(a => ({
      name: a.filename,
      contentType: a.contentType,
      data: aes.decrypt(a.data)
    }))
  }

  // Decrypted image attachments held in memory for a buffered or in-flight message, or null if none.
  function getAttachments (messageID) {
    return decryptAttachments(getRawAttachments(messageID))
  }

  // Attaches downloaded encrypted images to a message that was already buffered by addItem().
  // - If the message was deleted meanwhile (forgotten): dropped immediately.
  // - If still buffered in memory: stored in pendingAttachments for the next transactional flush.
  // - If in flight or already flushed: waits for any in-flight write in a loop (so a concurrent
  //   flush() splicing the row into a fresh write cannot leave orphaned pendingAttachments), then
  //   inserts into message_attachments (WHERE EXISTS guards against concurrent delete).
  function attachImages (messageID, attachments) {
    if (!attachments?.length || isForgotten(messageID)) return Promise.resolve()
    const run = (async () => {
      while (true) {
        if (isForgotten(messageID)) return
        if (isBuffered(messageID)) {
          setPendingAttachments(messageID, attachments)
          return
        }
        const status = await settled(messageID)
        if (status === 'forgotten' || isForgotten(messageID)) return
        if (isBuffered(messageID)) {
          setPendingAttachments(messageID, attachments)
          return
        }
        if (status === 'buffered') {
          // Another flush() moved the row out of batch into a new in-flight write before our
          // continuation resumed; loop and wait for that write too.
          continue
        }
        break
      }
      for (let idx = 0; idx < attachments.length; idx++) {
        if (isForgotten(messageID)) return
        const att = attachments[idx]
        try {
          await pool.query(INSERT_ATTACHMENT_SQL, [messageID, idx, att.filename, att.contentType, att.data])
        } catch (e) {
          logger.warn(`Saving image attachment for message ${messageID} failed: ${e?.message ?? e}`)
        }
      }
    })()
    attaching.add(run)
    const done = () => attaching.delete(run)
    run.then(done, done)
    return run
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
      deletePendingAttachments(id)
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

  return {
    addItem,
    submitBatch,
    flush,
    getMessage,
    getRawAttachments,
    decryptAttachments,
    getAttachments,
    attachImages,
    updateMessage,
    forget,
    settled,
    isBuffered,
    isForgotten,
    size: () => batch.length,
    attachmentBytes: () => bufferedAttachmentBytes,
    forgottenCount: () => forgotten.size,
    batchSize
  }
}

module.exports = createBatcher({
  pool: require('./clients/postgres'),
  aes: require('./aes'),
  size: process.env.MESSAGE_BATCH_SIZE
})
module.exports.createBatcher = createBatcher
module.exports.INSERT_ATTACHMENT_SQL = INSERT_ATTACHMENT_SQL
