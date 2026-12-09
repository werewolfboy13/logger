// update.js's per-message queue of UPDATEs.
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
process.env.AES_KEY = process.env.AES_KEY || 'test-key'
const src = relative => require.resolve(path.join(__dirname, '..', 'src', relative))
const stub = (relative, exports) => { const file = src(relative); require.cache[file] = { id: file, filename: file, loaded: true, exports } }
const fresh = relative => { delete require.cache[src(relative)]; return require(src(relative)) }
stub('db/messageBatcher.js', { updateMessage: () => null, settled: async () => 'saved' })
stub('bot/utils/cacheGuild.js', async () => {})
stub('db/interfaces/postgres/read.js', { getGuild: async () => ({}) })
const aes = require('../src/db/aes')
const tick = () => new Promise(resolve => setImmediate(resolve))

test('a failed UPDATE does not hold back the later edits of the message', async () => {
  const sent = []
  stub('db/clients/postgres.js', { query: async (sql, [content]) => { const t = aes.decrypt(content); sent.push(t); if (t === 'one') throw new Error('db hiccup') } })
  const { updateMessageByID } = fresh('db/interfaces/postgres/update.js')
  const a = updateMessageByID('m', 'one')
  const b = updateMessageByID('m', 'two')
  await assert.rejects(a, /db hiccup/)
  await b
  await updateMessageByID('m', 'three') // a later edit, after the failure
  assert.deepEqual(sent, ['one', 'two', 'three'])
})

test('edits stay in order when an earlier one finishes while others wait', async () => {
  const sent = []
  let release
  const gate = new Promise(resolve => { release = resolve })
  stub('db/clients/postgres.js', { query: async (sql, [content]) => { const t = aes.decrypt(content); if (t === 'two') await gate; sent.push(t) } })
  const { updateMessageByID } = fresh('db/interfaces/postgres/update.js')
  const edits = [updateMessageByID('m', 'one'), updateMessageByID('m', 'two'), updateMessageByID('m', 'three')]
  await edits[0]
  await tick() // 'one' is done and cleaned up; 'two' (slow) runs, 'three' waits
  edits.push(updateMessageByID('m', 'four'))
  await tick()
  release()
  await Promise.all(edits)
  assert.deepEqual(sent, ['one', 'two', 'three', 'four'])
})

test('the queue forgets a message once its UPDATEs have run, failed or not', async () => {
  stub('db/clients/postgres.js', { query: async (sql, [content]) => { if (aes.decrypt(content) === 'bad') throw new Error('db hiccup') } })
  const { updateMessageByID } = fresh('db/interfaces/postgres/update.js')
  const edits = [updateMessageByID('m', 'one'), updateMessageByID('m', 'bad'), updateMessageByID('n', 'two')]
  assert.equal(updateMessageByID.queued(), 2)
  await Promise.allSettled(edits)
  await tick()
  assert.equal(updateMessageByID.queued(), 0)
})
