// Stored messages: those still in the buffer of the batcher (or in a write that is running), and those
// already in Postgres.
//
// Failed DELETEs are kept and retried, at most maxPendingDeletes ids: past that the oldest are dropped,
// with a warning, and those messages stay in storage until something else removes them. A retry
// deletes retryChunk ids per statement, and stops at the first chunk that fails (the database is
// still down: each chunk would wait for its own timeout).
const MAX_PENDING_DELETES = 50000
const RETRY_CHUNK = 1000

function createMessageStore ({ batcher, getMessageById, getMessagesByIds, getMessageAttachments = null, deleteMessages, logger = console, maxPendingDeletes = MAX_PENDING_DELETES, retryChunk = RETRY_CHUNK }) {
  const pendingDeletes = new Set() // ids whose DELETE failed, oldest first, retried by retryDeletes()
  const running = new Set() // removals still running, awaited on shutdown

  function keepForRetry (ids) {
    for (const id of ids) pendingDeletes.add(id) // an id already kept keeps its place
    let dropped = 0
    for (const id of pendingDeletes) {
      if (pendingDeletes.size <= maxPendingDeletes) break
      pendingDeletes.delete(id)
      dropped++
    }
    if (dropped) logger.warn(`${dropped} deleted message(s) will not be retried (more than ${maxPendingDeletes} DELETEs failed); they may stay in storage`)
  }

  // Deletes from Postgres once the running writes have finished, so a late insert is deleted too.
  // A failed DELETE is kept and retried later; it never stops the log. Resolves to whether it worked.
  async function deleteFromPostgres (ids) {
    await batcher.settled()
    try {
      await deleteMessages(ids)
      for (const id of ids) pendingDeletes.delete(id)
      return true
    } catch (e) {
      keepForRetry(ids)
      logger.warn(`Deleting ${ids.length} deleted message(s) from storage failed, will retry: ${e?.message ?? e}`)
      return false
    }
  }

  // Retries DELETEs that failed (the bot calls it with the timed flush, and on shutdown).
  async function retryDeletes () {
    const ids = [...pendingDeletes]
    for (let i = 0; i < ids.length; i += retryChunk) {
      if (!(await deleteFromPostgres(ids.slice(i, i + retryChunk)))) return
    }
  }

  return {
    // One message, or null (an edit's text before).
    async find (id) {
      return batcher.getMessage(id) ?? await getMessageById(id) ?? null
    },

    // Removes deleted messages everywhere, and returns what was stored about them, oldest first, when
    // wanted() resolves true (the server logs them). Call it before any await of your own: the buffered
    // copies are taken and the batcher forgets the ids synchronously, before this returns its promise, so
    // no write can store them afterwards, whatever fails later. Each message is forgotten whether or not
    // it was found: it may be in a write that has not finished yet.
    //
    // The result comes once the stored copies are read. The DELETE runs after the read (it would find
    // nothing before), but the log does not wait for it: during an outage it waits for the running
    // writes and its own timeout. close() waits for it.
    take (ids, wanted = async () => true, { includeAttachments = false } = {}) {
      if (!ids.length) return Promise.resolve([])
      const buffered = new Map()
      const rawBufferedAttachments = new Map()
      const mayNeedAttachments = includeAttachments !== false
      for (const id of ids) {
        try {
          const row = batcher.getMessage(id)
          if (row) buffered.set(id, row)
        } catch {} // a row that does not decrypt is still forgotten below
        if (mayNeedAttachments) {
          try {
            // Capture encrypted entries synchronously without decrypting until wantAttachments is true.
            const raw = batcher.getRawAttachments
              ? batcher.getRawAttachments(id)
              : batcher.getAttachments?.(id)
            if (raw?.length) rawBufferedAttachments.set(id, raw)
          } catch {}
        }
      }
      batcher.forget(ids)

      const reading = (async () => {
        if (!(await wanted())) return []
        const found = new Map()
        try {
          for (const row of await getMessagesByIds(ids)) found.set(row.id, row)
        } catch (e) {
          logger.warn(`Reading ${ids.length} deleted message(s) from storage failed: ${e?.message ?? e}`)
        }
        for (const [id, row] of buffered) found.set(id, row) // the buffer's copy is newer
        const wantAttachments = typeof includeAttachments === 'function' ? Boolean(await includeAttachments()) : Boolean(includeAttachments)
        if (wantAttachments) {
          for (const [id, row] of found) {
            if (rawBufferedAttachments.has(id)) {
              try {
                const raw = rawBufferedAttachments.get(id)
                const decrypted = batcher.getRawAttachments && batcher.decryptAttachments
                  ? batcher.decryptAttachments(raw)
                  : raw
                if (decrypted?.length) row.attachments = decrypted
              } catch (e) {
                logger.warn(`Decrypting buffered attachments for deleted message ${id} failed: ${e?.message ?? e}`)
              }
            } else if (getMessageAttachments) {
              try {
                const atts = await getMessageAttachments(id)
                if (atts?.length) row.attachments = atts
              } catch (e) {
                logger.warn(`Reading attachments for deleted message ${id} failed: ${e?.message ?? e}`)
              }
            }
          }
        }
        return [...found.values()].sort((a, b) => Number(a.ts) - Number(b.ts))
      })()
      const removal = reading.then(() => {}, () => {}).then(() => deleteFromPostgres(ids))
      running.add(removal)
      removal.then(() => running.delete(removal))
      return reading
    },

    retryDeletes,

    // Resolves once the removals running now have finished their DELETE (worked or kept for retry).
    settled: () => Promise.allSettled([...running]),

    // On shutdown, before Postgres closes: waits for removals still running, then retries failed DELETEs.
    async close () {
      await Promise.allSettled([...running])
      await retryDeletes()
    },

    pendingDeletes: () => pendingDeletes.size
  }
}

let store = null
function botMessageStore () {
  if (!store) {
    const read = require('../../db/interfaces/postgres/read')
    store = createMessageStore({
      batcher: require('../../db/messageBatcher'),
      getMessageById: read.getMessageById,
      getMessagesByIds: read.getMessagesByIds,
      getMessageAttachments: read.getMessageAttachments,
      deleteMessages: require('../../db/interfaces/postgres/delete').deleteMessages,
      logger: global.logger ?? console
    })
  }
  return store
}

module.exports = { createMessageStore, botMessageStore, MAX_PENDING_DELETES, RETRY_CHUNK }
