// Stored messages: those still in the batcher's buffer, and those already in Postgres.
function createMessageStore ({ batcher, getMessageById, getMessagesByIds, deleteMessages }) {
  return {
    // One message, or null.
    async find (id) {
      return batcher.getMessage(id) ?? await getMessageById(id) ?? null
    },

    // Several messages, oldest first. A message in both places is taken from the buffer (newer text).
    async findMany (ids) {
      const found = new Map()
      for (const row of await getMessagesByIds(ids)) found.set(row.id, row)
      for (const id of ids) {
        const buffered = batcher.getMessage(id)
        if (buffered) found.set(id, buffered)
      }
      return [...found.values()].sort((a, b) => Number(a.ts) - Number(b.ts))
    },

    // Deletes messages everywhere, whether or not they were found: one can be in a write that is running,
    // invisible to find. The batcher forgets them (no later write stores them), then once the running
    // writes finish they are deleted from Postgres.
    async forget (ids) {
      if (!ids.length) return
      batcher.forget(ids)
      await batcher.settled()
      await deleteMessages(ids)
    }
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
      deleteMessages: require('../../db/interfaces/postgres/delete').deleteMessages
    })
  }
  return store
}

module.exports = { createMessageStore, botMessageStore }
