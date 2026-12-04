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

    // Deletes messages everywhere. A message can be in a write that is running: the buffer is cleared,
    // then once running writes finish (a failed one puts its rows back) cleared again, then Postgres.
    async forget (ids) {
      if (!ids.length) return
      batcher.removeMessages(ids)
      await batcher.settled()
      batcher.removeMessages(ids)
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
