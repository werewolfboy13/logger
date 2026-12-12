const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { createDelayedWork } = require('../src/bot/modules/delayedWork')
const { fakeLogger } = require('./helpers')

const tick = () => new Promise(resolve => setImmediate(resolve))

test('a wait resolves to false after its time when nothing cuts it short', async () => {
  const delayed = createDelayedWork()
  let done = false
  const waiting = delayed.wait(20).then(cut => { done = true; return cut })
  await tick()
  assert.equal(done, false)
  assert.equal(delayed.sleeping(), 1)
  assert.equal(await waiting, false, 'not cut short')
  assert.equal(delayed.sleeping(), 0)
})

test('a wait cut short by finish() resolves to true', async () => {
  const delayed = createDelayedWork()
  const waiting = delayed.wait(60000)
  await tick()
  await delayed.finish()
  assert.equal(await waiting, true)
})

test('finish() cuts the waits short and resolves once the tracked work has settled', async () => {
  const delayed = createDelayedWork()
  const order = []
  const work = delayed.track((async () => { await delayed.wait(60000); order.push('looked again'); await tick(); order.push('logged') })())
  const failing = delayed.track((async () => { await delayed.wait(60000); throw new Error('send failed') })())
  failing.catch(() => {})
  await delayed.finish()
  order.push('finished')
  assert.deepEqual(order, ['looked again', 'logged', 'finished'])
  await work
  assert.equal(delayed.running(), 0)
  assert.equal(delayed.sleeping(), 0)
})

test('after finish(), a new wait does not wait', async () => {
  const delayed = createDelayedWork()
  await delayed.finish()
  let done = null
  delayed.wait(60000).then(cut => { done = cut })
  await tick()
  assert.equal(done, true, 'resolved at once, as cut short')
})

test('finish() also waits for work tracked while it is already waiting', async () => {
  const delayed = createDelayedWork()
  const order = []
  delayed.track((async () => {
    await delayed.wait(60000)
    order.push('first')
    delayed.track((async () => {
      await tick()
      order.push('second')
    })())
  })())
  await delayed.finish()
  order.push('finished')
  assert.deepEqual(order, ['first', 'second', 'finished'])
  assert.equal(delayed.running(), 0)
})

// The bot's ban and invite-delete handlers use the shared delayed work, which shutdown finishes.
const src = relative => require.resolve(path.join(__dirname, '..', 'src', relative))
function stub (relative, exports) {
  const file = src(relative)
  require.cache[file] = { id: file, filename: file, loaded: true, exports }
}
function freshBot () {
  for (const file of ['bot/modules/delayedWork.js', 'bot/events/guildBanAdd.js', 'bot/events/inviteDelete.js']) delete require.cache[src(file)]
  return require(src('bot/modules/delayedWork.js')).botDelayedWork()
}

test('shutdown cuts a ban\'s second look short, and waits for its log', async () => {
  global.logger = fakeLogger()
  const sent = []
  stub('bot/modules/webhooksender.js', async pkg => { await tick(); sent.push(pkg) })
  const delayed = freshBot()
  let looks = 0
  const guild = { id: 'g1', fetchAuditLogs: async () => { looks++; return { entries: new Map() } } }
  const user = { id: 'u1', username: 'u1', tag: 'u1', bot: false, createdTimestamp: 0, displayAvatarURL: () => '' }
  const banning = require(src('bot/events/guildBanAdd.js')).handle({ guild, user, reason: null })
  await tick()
  assert.equal(delayed.sleeping(), 1, 'waiting for the second look')
  const started = Date.now()
  await delayed.finish()
  assert.ok(Date.now() - started < 1000, 'not the full wait')
  assert.equal(looks, 2)
  assert.equal(sent.length, 1)
  assert.match(sent[0].embeds[0].fields.at(-1).value, /Perpetrator = Unknown/)
  await banning
})

test('shutdown cuts a deleted invite\'s wait short and leaves it in the cache', async () => {
  const calls = []
  stub('bot/modules/invitecache.js', {
    noteDeleted: (id, code) => calls.push(['note', code]),
    deleteInvite: async (id, code) => { await tick(); calls.push(['delete', code]) }
  })
  const delayed = freshBot()
  const deleting = require(src('bot/events/inviteDelete.js')).handle({ code: 'abc', guild: { id: 'g1' } })
  await tick()
  assert.equal(delayed.sleeping(), 1)
  const started = Date.now()
  await delayed.finish()
  assert.ok(Date.now() - started < 1000, 'not the full wait')
  await deleting
  assert.deepEqual(calls, [['note', 'abc']], 'noted as deleted, but not removed from the cache')
})

test('after its full wait, a deleted invite leaves the cache', async () => {
  const calls = []
  const handle = require(src('bot/events/inviteDelete.js')).createHandler({
    inviteCache: { noteDeleted: (id, code) => calls.push(['note', code]), deleteInvite: async (id, code) => calls.push(['delete', code]) },
    wait: async () => false
  })
  await handle({ code: 'abc', guild: { id: 'g1' } })
  assert.deepEqual(calls, [['note', 'abc'], ['delete', 'abc']])
})
