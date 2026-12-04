// Stored messages: those still in the batcher's buffer (or in a write that is running), and those
// already in Postgres.
function createMessageStore ({ batcher, getMessageById, getMessagesByIds, deleteMessages, logger = console }) {
  const pendingDeletes = new Set() // ids whose DELETE failed, retried by retryDeletes()
  const running = new Set() // removals still running, awaited on shutdown

  // Deletes from Postgres once the running writes have finished, so a late insert is deleted too.
  // A failed DELETE is kept and retried later; it never stops the log.
  async function deleteFromPostgres (ids) {
    await batcher.settled()
    try {
      await deleteMessages(ids)
      for (const id of ids) pendingDeletes.delete(id)
    } catch (e) {
      for (const id of ids) pendingDeletes.add(id)
      logger.warn(`Deleting ${ids.length} deleted message(s) from storage failed, will retry: ${e?.message ?? e}`)
    }
  }

  // Retries DELETEs that failed (the bot calls it with the timed flush, and on shutdown).
  async function retryDeletes () {
    if (!pendingDeletes.size) return
    await deleteFromPostgres([...pendingDeletes])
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
    take (ids, wanted = async () => true) {
      if (!ids.length) return Promise.resolve([])
      const buffered = new Map()
      for (const id of ids) {
        try {
          const row = batcher.getMessage(id)
          if (row) buffered.set(id, row)
        } catch {} // a row that does not decrypt is still forgotten below
      }
      batcher.forget(ids)

      const removal = (async () => {
        try {
          if (!(await wanted())) return []
          const found = new Map()
          try {
            for (const row of await getMessagesByIds(ids)) found.set(row.id, row)
          } catch (e) {
            logger.warn(`Reading ${ids.length} deleted message(s) from storage failed: ${e?.message ?? e}`)
          }
          for (const [id, row] of buffered) found.set(id, row) // the buffer's copy is newer
          return [...found.values()].sort((a, b) => Number(a.ts) - Number(b.ts))
        } finally {
          await deleteFromPostgres(ids)
        }
      })()
      running.add(removal)
      removal.then(() => running.delete(removal), () => running.delete(removal))
      return removal
    },

    retryDeletes,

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
      deleteMessages: require('../../db/interfaces/postgres/delete').deleteMessages,
      logger: global.logger ?? console
    })
  }
  return store
}

module.exports = { createMessageStore, botMessageStore }
