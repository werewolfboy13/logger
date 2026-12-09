const test = require('node:test')
const assert = require('node:assert/strict')
const { Collection, Events, MessageType } = require('discord.js')
const { fakeLogger } = require('./helpers')

process.env.AES_KEY = process.env.AES_KEY || 'test-key'
const load = name => require(`../src/bot/events/${name}.js`)

// Objects shaped like discord.js structures.
const user = (id, extra = {}) => ({ id, username: id.replace(/^u/, 'user'), tag: id.replace(/^u/, 'user'), bot: false, displayAvatarURL: () => `https://cdn/${id}.png`, ...extra })
const settingsWith = ({ ignored = [], logBots = false, logs = { messageDelete: 'log1', messageUpdate: 'log1', messageDeleteBulk: 'log1' }, disabled = [] } = {}) => ({
  isChannelIgnored: id => ignored.includes(id),
  isLogBots: () => logBots,
  getEventByName: name => logs[name],
  eventIsDisabled: name => disabled.includes(name)
})

function clientWith ({ settings = settingsWith(), users = [], members = new Map(), fetchMember } = {}) {
  const guild = {
    id: 'g1',
    members: {
      cache: members,
      fetch: fetchMember ?? (async id => { throw Object.assign(new Error('Unknown Member'), { code: 10007, id }) })
    }
  }
  return {
    user: { id: 'bot' },
    guildSettingsCache: settings ? { g1: settings } : {},
    guilds: { cache: new Map([['g1', guild]]) },
    users: { cache: new Map(users.map(u => [u.id, u])) },
    guild
  }
}

test('the message events listen to the right discord.js events; only bulk delete is a server log', () => {
  assert.equal(load('messageCreate').on, Events.MessageCreate)
  assert.equal(load('messageDelete').on, Events.MessageDelete)
  assert.equal(load('messageUpdate').on, Events.MessageUpdate)
  assert.equal(load('messageDeleteBulk').on, Events.MessageBulkDelete)
  // Create, delete and update run in every server (storage), like upstream; the sender checks the
  // log settings. Bulk delete also cleans storage, so it runs everywhere too.
  for (const name of ['messageCreate', 'messageDelete', 'messageUpdate', 'messageDeleteBulk']) assert.equal(load(name).guildId, undefined, name)
})

// messageCreate

function newMessage (extra = {}) {
  return {
    id: 'm1',
    guildId: 'g1',
    channelId: 'c1',
    type: MessageType.Default,
    content: 'hi',
    author: user('u1'),
    member: {},
    channel: { isThread: () => false },
    inGuild: () => true,
    createdTimestamp: 0,
    ...extra
  }
}

function createSetup (options) {
  const client = clientWith(options)
  const stored = []
  const cached = []
  const handle = load('messageCreate').createHandler({
    client,
    cacheGuild: async id => { cached.push(id); client.guildSettingsCache[id] = settingsWith() },
    cacheMessage: async m => stored.push(m.id)
  })
  return { handle, stored, cached }
}

test('a server message is stored', async () => {
  const { handle, stored } = createSetup()
  await handle(newMessage())
  assert.deepEqual(stored, ['m1'])
})

test('direct messages, the bot\'s own, automod notices and webhook messages are not stored', async () => {
  const { handle, stored } = createSetup()
  await handle(newMessage({ inGuild: () => false }))
  await handle(newMessage({ author: user('bot') }))
  await handle(newMessage({ type: MessageType.AutoModerationAction }))
  await handle(newMessage({ type: MessageType.ContextMenuCommand }))
  await handle(newMessage({ member: null }))
  assert.deepEqual(stored, [])
})

test('ignored channels, and threads in them, are not stored', async () => {
  const { handle, stored } = createSetup({ settings: settingsWith({ ignored: ['c1'] }) })
  await handle(newMessage())
  await handle(newMessage({ channelId: 't1', channel: { isThread: () => true, parentId: 'c1' } }))
  await handle(newMessage({ channelId: 'c2' }))
  assert.deepEqual(stored, ['m1'])
})

test('bots are stored only when the server logs bots', async () => {
  const off = createSetup()
  await off.handle(newMessage({ author: user('b1', { bot: true }) }))
  assert.deepEqual(off.stored, [])
  const on = createSetup({ settings: settingsWith({ logBots: true }) })
  await on.handle(newMessage({ author: user('b1', { bot: true }) }))
  assert.deepEqual(on.stored, ['m1'])
})

test('a server without cached settings is cached first', async () => {
  const { handle, stored, cached } = createSetup({ settings: null })
  await handle(newMessage())
  assert.deepEqual(cached, ['g1'])
  assert.deepEqual(stored, ['m1'])
})

// A store like storedMessages' take(): records what is forgotten, and returns the stored rows only
// when wanted() says the server logs them.
function fakeStore (stored, { forgotten, looked }) {
  return {
    take: async (ids, wanted) => {
      forgotten.push(ids)
      if (!(await wanted())) return []
      looked.push(ids)
      return stored.filter(m => ids.includes(m.id))
    }
  }
}

// messageDelete

function deleteSetup ({ stored = { id: 'm1', author_id: 'u1', content: 'hello', ts: new Date(1700000000000) }, ...options } = {}) {
  const client = clientWith(options)
  const sent = []
  const forgotten = []
  const looked = []
  const handle = load('messageDelete').createHandler({
    client,
    cacheGuild: async () => {},
    store: fakeStore(stored ? [stored] : [], { forgotten, looked }),
    send: async pkg => sent.push(pkg)
  })
  return { handle, sent, forgotten, looked, client }
}
// discord.js passes a partial message: id, channel and guild only.
const partial = { id: 'm1', guildId: 'g1', channelId: 'c1', guild: undefined, partial: true }

test('a deleted message is forgotten and logged with its stored text', async () => {
  const member = { user: user('u1'), nickname: 'Nick', displayAvatarURL: () => 'https://cdn/member.png' }
  member.user.tag = 'user1'
  const { handle, sent, forgotten } = deleteSetup({ members: new Map([['u1', member]]) })
  await handle(partial)
  assert.deepEqual(forgotten, [['m1']])
  assert.equal(sent.length, 1)
  const { guildID, eventName, embeds: [embed] } = sent[0]
  assert.equal(guildID, 'g1')
  assert.equal(eventName, 'messageDelete')
  assert.deepEqual(embed.author, { name: 'user1 (Nick)', icon_url: 'https://cdn/member.png' })
  assert.equal(embed.description, 'Message deleted in <#c1>')
  assert.deepEqual(embed.fields.map(f => f.name), ['Content', 'Date', 'ID'])
  assert.equal(embed.fields[0].value, 'hello')
  assert.equal(embed.fields[1].value, '<t:1700000000:F>')
  assert.match(embed.fields[2].value, /User = u1\nMessage = m1/)
})

test('a member not in the cache is fetched; one who left shows as the user, or as unknown', async () => {
  const fetched = { user: user('u1'), nickname: null, displayAvatarURL: () => 'x' }
  const a = deleteSetup({ fetchMember: async () => fetched })
  await a.handle(partial)
  assert.equal(a.sent[0].embeds[0].author.name, 'user1')

  const b = deleteSetup({ users: [user('u1')] })
  await b.handle(partial)
  assert.equal(b.sent[0].embeds[0].author.name, 'user1')

  const c = deleteSetup()
  await c.handle(partial)
  assert.deepEqual(c.sent[0].embeds[0].author, { name: 'Unknown user (u1)' })
})

test('long text is split, and cut so the embed stays under Discord\'s limit', async () => {
  const { handle, sent } = deleteSetup({ stored: { id: 'm1', author_id: 'u1', content: '\\*'.repeat(4000), ts: 0 } })
  await handle(partial)
  const fields = sent[0].embeds[0].fields
  assert.deepEqual(fields.slice(0, 4).map(f => f.name), ['Content', 'Continued', 'Continued', 'Continued'])
  const total = fields.reduce((n, f) => n + f.name.length + f.value.length, 0) + sent[0].embeds[0].description.length
  assert.ok(total < 6000, `embed has ${total} characters`)
})

test('unknown messages, direct messages and ignored channels are not logged', async () => {
  const unknown = deleteSetup({ stored: null })
  await unknown.handle(partial)
  assert.deepEqual(unknown.sent, [])

  const dm = deleteSetup()
  await dm.handle({ ...partial, guildId: null })
  assert.deepEqual(dm.sent, [])

  const ignored = deleteSetup({ settings: settingsWith({ ignored: ['c1'] }) })
  await ignored.handle(partial)
  assert.deepEqual(ignored.sent, [])
})

test('a deleted message is forgotten even when it was not found, is not logged, or the server has no settings', async () => {
  // It may be in a write that has not finished, where it cannot be found.
  const thread = { isThread: () => true, parentId: 'p1' }
  const cases = [
    [{ stored: null }, partial],
    [{ settings: settingsWith({ ignored: ['c1'] }) }, partial],
    [{ settings: settingsWith({ ignored: ['p1'] }) }, { ...partial, channel: thread }],
    [{ settings: settingsWith({ logs: {} }) }, partial],
    [{ settings: settingsWith({ disabled: ['messageDelete'] }) }, partial],
    [{ settings: null }, partial]
  ]
  for (const [options, message] of cases) {
    const s = deleteSetup(options)
    await s.handle(message)
    assert.deepEqual(s.forgotten, [['m1']], JSON.stringify(options))
    assert.deepEqual(s.sent, [])
    if (options.stored !== null) assert.deepEqual(s.looked, [], `nothing is read: ${JSON.stringify(options)}`)
  }
})

test('the server\'s settings are cached first when missing, inside take() so the message is forgotten first', async () => {
  const client = clientWith({ settings: null })
  const order = []
  const handle = load('messageDelete').createHandler({
    client,
    cacheGuild: async id => { order.push('cacheGuild'); client.guildSettingsCache[id] = settingsWith() },
    store: { take: async (ids, wanted) => { order.push('forget'); return (await wanted()) ? [{ id: 'm1', author_id: 'u1', content: 'x', ts: 0 }] : [] } },
    send: async () => order.push('send')
  })
  await handle(partial)
  assert.deepEqual(order, ['forget', 'cacheGuild', 'send'])
})

// messageUpdate

function updateSetup ({ before = { id: 'm1', content: 'old' }, ...options } = {}) {
  const client = clientWith(options)
  const sent = []
  const updated = []
  const handle = load('messageUpdate').createHandler({
    client,
    cacheGuild: async () => {},
    findStored: async id => (before && before.id === id ? before : null),
    updateStored: async (id, content) => updated.push([id, content]),
    send: async pkg => sent.push(pkg)
  })
  return { handle, sent, updated }
}
const edited = (extra = {}) => ({
  id: 'm1',
  guildId: 'g1',
  channelId: 'c1',
  content: 'new',
  author: user('u1'),
  member: null,
  channel: { name: 'general', isThread: () => false },
  ...extra
})

test('an edit is logged with the text before and now, and the stored text is updated', async () => {
  const { handle, sent, updated } = updateSetup()
  await handle({ id: 'm1', partial: true }, edited())
  assert.deepEqual(updated, [['m1', 'new']])
  const embed = sent[0].embeds[0]
  assert.equal(sent[0].eventName, 'messageUpdate')
  assert.deepEqual(embed.fields.map(f => [f.name, f.value.split('\n')[0]]), [['Channel', '<#c1> (general)'], ['Now', 'new'], ['Previous', 'old'], ['ID', '```ini']])
  assert.match(embed.fields[0].value, /discord\.com\/channels\/g1\/c1\/m1/)
  assert.equal(embed.description, '**user1** updated their message in: general.')
})

test('a link preview loading is not an edit, even when the text has Markdown in it', async () => {
  // Stored text is escaped, the new text is not: they must be compared in the same form.
  const { handle, sent, updated } = updateSetup({ before: { id: 'm1', content: 'see \\*this\\* https:\\/\\/x.com' } })
  await handle({}, edited({ content: 'see *this* https://x.com' }))
  assert.deepEqual(sent, [])
  assert.deepEqual(updated, [])
})

test('bots\' edits are logged only when the server logs bots (and only real edits)', async () => {
  const off = updateSetup()
  await off.handle({}, edited({ author: user('b1', { bot: true }) }))
  assert.deepEqual(off.sent, [])
  const on = updateSetup({ settings: settingsWith({ logBots: true }) })
  await on.handle({}, edited({ author: user('b1', { bot: true }) }))
  assert.equal(on.sent.length, 1)
  await on.handle({}, edited({ author: user('b1', { bot: true }), content: 'old' }))
  assert.equal(on.sent.length, 1)
})

test('where edits are not logged, a real edit is still stored, but nothing is logged; a link preview stores nothing', async () => {
  for (const settings of [settingsWith({ logs: {} }), settingsWith({ disabled: ['messageUpdate'] })]) {
    const s = updateSetup({ settings })
    await s.handle({}, edited())
    assert.deepEqual(s.sent, [])
    assert.deepEqual(s.updated, [['m1', 'new']])
    await s.handle({}, edited({ content: 'old' })) // same text: a link preview loading
    assert.deepEqual(s.updated, [['m1', 'new']])
  }
  // Ignored channels and bots are still skipped first.
  const quiet = updateSetup({ settings: settingsWith({ logs: {}, ignored: ['c1', 'p1'] }) })
  await quiet.handle({}, edited())
  await quiet.handle({}, edited({ channelId: 't1', channel: { name: 'thread', isThread: () => true, parentId: 'p1' } }))
  await quiet.handle({}, edited({ channelId: 'c2', author: user('b1', { bot: true }) }))
  assert.deepEqual(quiet.updated, [])
})

test('edits in ignored channels, or threads of one, are neither logged nor stored', async () => {
  const s = updateSetup({ settings: settingsWith({ ignored: ['c1', 'p1'] }) })
  await s.handle({}, edited())
  await s.handle({}, edited({ channelId: 't1', channel: { name: 'thread', isThread: () => true, parentId: 'p1' } }))
  assert.deepEqual(s.sent, [])
  assert.deepEqual(s.updated, [])
})

test('edits of unknown messages, the bot\'s own, or to empty text are not logged', async () => {
  const s = updateSetup()
  await s.handle({}, edited({ id: 'other' }))
  await s.handle({}, edited({ author: user('bot') }))
  await s.handle({}, edited({ content: '' }))
  await s.handle({}, edited({ guildId: null }))
  assert.deepEqual(s.sent, [])
  assert.deepEqual(s.updated, [])
})

test('threads are named as threads', async () => {
  const { handle, sent } = updateSetup()
  await handle({}, edited({ channel: { name: 'help', isThread: () => true } }))
  assert.equal(sent[0].embeds[0].fields[0].name, 'Thread')
})

test('a long edit goes in two messages, each within Discord\'s description limit', async () => {
  const { handle, sent } = updateSetup({ before: { id: 'm1', content: 'b'.repeat(3000) } })
  await handle({}, edited({ content: '*'.repeat(3000) })) // escaped, 6,000 characters
  assert.equal(sent.length, 2)
  assert.equal(sent[0].noFooter, true)
  assert.deepEqual(sent[0].embeds[0].fields, [])
  assert.match(sent[0].embeds[0].description, /\*\*__Now__\*\*/)
  assert.ok(sent[0].embeds[0].description.length <= 4096)
  assert.equal(sent[1].embeds[0].author, undefined)
  assert.match(sent[1].embeds[0].description, /^\*\*__Previously__\*\*:\nbbb/)
  assert.ok(sent[1].embeds[0].description.length <= 4096)
  assert.equal(sent[1].embeds[0].fields.at(-1).name, 'ID')
})

// messageDeleteBulk

function bulkSetup ({ stored, env = {}, paste, ...options } = {}) {
  const client = clientWith(options)
  const sent = []
  const forgotten = []
  const looked = []
  const logger = fakeLogger()
  const handle = load('messageDeleteBulk').createHandler({
    client,
    cacheGuild: async () => {},
    store: fakeStore(stored, { forgotten, looked }),
    // The real sender runs prepare() only once it can deliver the log.
    send: async pkg => { if (pkg.prepare) await pkg.prepare(pkg); sent.push(pkg) },
    paste: paste ?? (async () => 'abc'),
    env,
    logger
  })
  return { handle, sent, forgotten, logger, looked }
}
const deletedMessages = ids => new Collection(ids.map(id => [id, { id, partial: true }]))
const rows = [
  { id: 'm1', author_id: 'u1', content: 'first', ts: new Date(Date.UTC(2026, 0, 1)) },
  { id: 'm2', author_id: 'u9', content: 'second', ts: new Date(Date.UTC(2026, 0, 2)) }
]

test('the text file and the paste show the text as typed, not as stored (escaped for embeds)', async () => {
  const { storedContent } = require('../src/bot/utils/messageText')
  const typed = '**hi** _there_ ~~gone~~ https://x.com/a_b (c) `code` ¯\\_(ツ)_/¯'
  const escaped = [{ id: 'm1', author_id: 'u1', content: storedContent(typed), ts: new Date(Date.UTC(2026, 0, 1)) }]
  const file = bulkSetup({ stored: escaped })
  await file.handle(deletedMessages(['m1']), { id: 'c1', guildId: 'g1' })
  assert.equal(file.sent[0].files[0].data.toString(), `Unknown user (u1) | Thu, 01 Jan 2026 00:00:00 GMT: ${typed}`)
  const uploads = []
  const env = { PASTE_CREATE_ENDPOINT: 'https://paste.example/documents', PASTE_BASE_URL: 'https://paste.example' }
  const paste = bulkSetup({ stored: escaped, env, paste: async text => { uploads.push(text); return 'k' } })
  await paste.handle(deletedMessages(['m1']), { id: 'c1', guildId: 'g1' })
  assert.equal(uploads[0], `Unknown user (u1) | Thu, 01 Jan 2026 00:00:00 GMT: ${typed}`)
})

test('bulk-deleted messages are forgotten, and logged with a text file of what they said', async () => {
  const { handle, sent, forgotten } = bulkSetup({ stored: rows, users: [user('u1')] })
  await handle(deletedMessages(['m1', 'm2', 'm3']), { id: 'c1', guildId: 'g1' })
  assert.deepEqual(forgotten, [['m1', 'm2', 'm3']], 'all of them, found or not')
  assert.equal(sent[0].guildID, 'g1')
  assert.equal(sent[0].eventName, 'messageDeleteBulk')
  assert.equal(sent[0].embeds[0].description, '**2** message(s) were deleted and known in cache')
  assert.equal(sent[0].files[0].name, 'deleted-messages.txt')
  assert.equal(sent[0].files[0].contentType, 'text/plain; charset=utf-8')
  assert.equal(sent[0].files[0].data.toString(), 'user1 (u1) | Thu, 01 Jan 2026 00:00:00 GMT: first\r\nUnknown user (u9) | Fri, 02 Jan 2026 00:00:00 GMT: second')
})

test('when none of them were stored, nothing is logged (they are still forgotten)', async () => {
  const { handle, sent, forgotten } = bulkSetup({ stored: [] })
  await handle(deletedMessages(['m3']), { id: 'c1', guildId: 'g1' })
  assert.deepEqual(sent, [])
  assert.deepEqual(forgotten, [['m3']])
})

test('in a server that does not log bulk deletes, nothing is read, uploaded or sent, but storage is cleaned', async () => {
  const env = { PASTE_CREATE_ENDPOINT: 'https://paste.example/documents', PASTE_BASE_URL: 'https://paste.example' }
  const thread = { id: 't1', guildId: 'g1', isThread: () => true, parentId: 'p1' }
  const cases = [
    [settingsWith({ logs: {} })],
    [settingsWith({ disabled: ['messageDeleteBulk'] })],
    [null],
    [settingsWith({ ignored: ['c1'] })],
    [settingsWith({ ignored: ['p1'] }), thread]
  ]
  for (const [settings, channel = { id: 'c1', guildId: 'g1' }] of cases) {
    const uploads = []
    const s = bulkSetup({ stored: rows, env, settings, paste: async text => { uploads.push(text); return 'k' } })
    await s.handle(deletedMessages(['m1', 'm2']), channel)
    assert.deepEqual(uploads, [])
    assert.deepEqual(s.looked, [])
    assert.deepEqual(s.sent, [])
    assert.deepEqual(s.forgotten, [['m1', 'm2']])
  }
})

test('without PASTE_BASE_URL the text is attached, not uploaded', async () => {
  const uploads = []
  const { handle, sent } = bulkSetup({ stored: rows, env: { PASTE_CREATE_ENDPOINT: 'https://paste.example/documents' }, paste: async t => { uploads.push(t); return 'k' } })
  await handle(deletedMessages(['m1']), { id: 'c1', guildId: 'g1' })
  assert.deepEqual(uploads, [])
  assert.equal(sent[0].files[0].name, 'deleted-messages.txt')
})

test('with a paste server, the log links to it instead of attaching a file', async () => {
  const uploads = []
  const env = { PASTE_CREATE_ENDPOINT: 'https://paste.example/documents', PASTE_BASE_URL: 'https://paste.example' }
  const { handle, sent } = bulkSetup({ stored: rows, env, paste: async (text, e) => { uploads.push([text, e]); return 'k1' } })
  await handle(deletedMessages(['m1']), { id: 'c1', guildId: 'g1' })
  assert.equal(uploads.length, 1)
  assert.match(sent[0].embeds[0].description, /\[link to messages\]\(https:\/\/paste\.example\/k1\.txt\)$/)
  assert.equal(sent[0].files, undefined)
})

test('the paste upload happens only when the sender gets to prepare() (it can deliver the log)', async () => {
  const uploads = []
  const env = { PASTE_CREATE_ENDPOINT: 'https://paste.example/documents', PASTE_BASE_URL: 'https://paste.example' }
  const sent = []
  const handle = load('messageDeleteBulk').createHandler({
    client: clientWith(),
    cacheGuild: async () => {},
    store: fakeStore(rows, { forgotten: [], looked: [] }),
    send: async pkg => sent.push(pkg), // a sender that drops the log (no webhook, say)
    paste: async t => { uploads.push(t); return 'k' },
    env,
    logger: fakeLogger()
  })
  await handle(deletedMessages(['m1']), { id: 'c1', guildId: 'g1' })
  assert.equal(sent.length, 1)
  assert.equal(typeof sent[0].prepare, 'function')
  assert.deepEqual(uploads, [])
})

test('when the paste server fails, the text is attached instead, and the log still goes out', async () => {
  const env = { PASTE_CREATE_ENDPOINT: 'https://paste.example/documents', PASTE_BASE_URL: 'https://paste.example' }
  const { handle, sent, logger } = bulkSetup({ stored: rows, env, paste: async () => { throw new Error('timeout') } })
  await handle(deletedMessages(['m1']), { id: 'c1', guildId: 'g1' })
  assert.equal(sent[0].files[0].name, 'deleted-messages.txt')
  assert.match(logger.calls.warn[0][0], /paste server failed/)
})

test('the ported message events are registered', () => {
  const { ported } = require('../src/miscellaneous/listenerIndexer')()
  const events = ported.map(e => e.on)
  for (const e of [Events.MessageCreate, Events.MessageDelete, Events.MessageUpdate, Events.MessageBulkDelete]) assert.ok(events.includes(e), e)
})

test('the paste upload posts the text with the token, with time limits, and returns the key', async () => {
  // superagent is replaced: no request leaves the test.
  const calls = []
  let answer = { status: 200, body: { key: 'k1' } }
  const request = {
    set (name, value) { calls.push(['set', name, value]); return request },
    timeout (limits) { calls.push(['timeout', limits]); return request },
    send (body) { calls.push(['send', body]); return Promise.resolve(answer) }
  }
  const saFile = require.resolve('superagent')
  const real = require.cache[saFile]
  require.cache[saFile] = { id: saFile, filename: saFile, loaded: true, exports: { post: url => { calls.push(['post', url]); return request } } }
  try {
    const { pasteToServer } = load('messageDeleteBulk')
    const env = { PASTE_CREATE_ENDPOINT: 'https://paste.example/documents', PASTE_CREATE_TOKEN: 'tok' }
    assert.equal(await pasteToServer('some text', env), 'k1')
    assert.deepEqual(calls, [
      ['post', 'https://paste.example/documents'],
      ['set', 'Authorization', 'tok'],
      ['set', 'Content-Type', 'text/plain'],
      ['timeout', { response: 10000, deadline: 20000 }],
      ['send', 'some text']
    ])
    answer = { status: 200, body: {} }
    await assert.rejects(pasteToServer('x', env), /no document key/)
  } finally {
    if (real) require.cache[saFile] = real
    else delete require.cache[saFile]
  }
})

test('a huge edit keeps both descriptions within Discord\'s limit', async () => {
  const { handle, sent } = updateSetup({ before: { id: 'm1', content: 'b'.repeat(6000) } })
  await handle({}, edited({ content: '*'.repeat(3000) }))
  assert.ok(sent[1].embeds[0].description.length <= 4096)
  assert.match(sent[1].embeds[0].description, /…$/)
})

test('each message event\'s default handler is wired to the bot\'s real modules', async () => {
  const path = require('node:path')
  const stub = (relative, exports) => {
    const file = require.resolve(path.join(__dirname, '..', 'src', relative))
    require.cache[file] = { id: file, filename: file, loaded: true, exports }
  }
  const calls = []
  stub('bot/utils/cacheGuild.js', async id => calls.push(['cacheGuild', id]))
  stub('db/interfaces/postgres/create.js', { cacheMessage: async m => calls.push(['cacheMessage', m.id]) })
  stub('db/interfaces/postgres/update.js', { updateMessageByID: async (id, c) => calls.push(['updateStored', id, c]) })
  stub('bot/utils/storedMessages.js', {
    botMessageStore: () => ({
      find: async id => ({ id, author_id: 'u1', content: 'old', ts: 0 }),
      take: async (ids, wanted) => {
        calls.push(['forget', ids])
        return (await wanted()) ? ids.map(id => ({ id, author_id: 'u1', content: 'old', ts: 0 })) : []
      }
    })
  })
  stub('bot/modules/webhooksender.js', async pkg => calls.push(['send', pkg.eventName]))
  global.logger = fakeLogger()
  global.bot = clientWith({ users: [user('u1')] })
  for (const name of ['messageCreate', 'messageDelete', 'messageUpdate', 'messageDeleteBulk']) {
    delete require.cache[require.resolve(`../src/bot/events/${name}.js`)]
  }
  await load('messageCreate').handle(newMessage())
  await load('messageDelete').handle(partial)
  await load('messageUpdate').handle({}, edited())
  global.bot.guildSettingsCache = {} // so the bulk handler caches the server's settings first
  stub('bot/utils/cacheGuild.js', async id => { calls.push(['cacheGuild', id]); global.bot.guildSettingsCache[id] = settingsWith() })
  delete require.cache[require.resolve('../src/bot/events/messageDeleteBulk.js')]
  await load('messageDeleteBulk').handle(deletedMessages(['m1']), { id: 'c1', guildId: 'g1' })
  delete global.bot
  assert.deepEqual(calls, [
    ['cacheMessage', 'm1'],
    ['forget', ['m1']], ['send', 'messageDelete'],
    ['updateStored', 'm1', 'new'], ['send', 'messageUpdate'],
    ['forget', ['m1']], ['cacheGuild', 'g1'], ['send', 'messageDeleteBulk']
  ])
})

test('a failing store does not drop the edit log; the failure is logged', async () => {
  const logger = fakeLogger()
  const sent = []
  const handle = load('messageUpdate').createHandler({
    client: clientWith(),
    cacheGuild: async () => {},
    findStored: async id => ({ id, content: 'old' }),
    updateStored: async () => { throw new Error('db down') },
    send: async pkg => sent.push(pkg),
    logger
  })
  await handle({}, edited())
  assert.equal(sent.length, 1)
  assert.match(logger.calls.warn[0][0], /Storing an edited message failed: db down/)
})

test('the edit log does not wait for a store that hangs', async () => {
  const sent = []
  const handle = load('messageUpdate').createHandler({
    client: clientWith(),
    cacheGuild: async () => {},
    findStored: async id => ({ id, content: 'old' }),
    updateStored: () => new Promise(() => {}),
    send: async pkg => sent.push(pkg),
    logger: fakeLogger()
  })
  handle({}, edited()) // never resolves: the store hangs
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve))
  assert.equal(sent.length, 1)
})

// Edits of one message in line: read and stored one after another.

// A store over one message's stored text, with each read and store recorded; reads[i] may be gated.
function editStore (initial, gates = {}) {
  const { storedContent } = require('../src/bot/utils/messageText')
  const state = { text: initial, steps: [] }
  let reads = 0
  state.findStored = async id => {
    const n = ++reads
    if (gates[n]) await gates[n]
    state.steps.push(`read ${state.text}`)
    return { id, content: state.text }
  }
  state.updateStored = async (id, content) => {
    await new Promise(resolve => setImmediate(resolve))
    state.text = storedContent(content)
    state.steps.push(`stored ${state.text}`)
  }
  return state
}
const nowAndPrevious = pkg => pkg.embeds[0].fields.filter(f => f.name === 'Now' || f.name === 'Previous').map(f => f.value)

test('two quick edits of a stored message are read and stored in order, so the older text is never stored last', async () => {
  let release
  const store = editStore('zero', { 1: new Promise(resolve => { release = resolve }) }) // the first read is slow
  const sent = []
  const handle = load('messageUpdate').createHandler({ client: clientWith(), cacheGuild: async () => {}, findStored: store.findStored, updateStored: store.updateStored, send: async pkg => sent.push(pkg), logger: fakeLogger() })
  const edits = [handle({}, edited({ content: 'one' })), handle({}, edited({ content: 'two' }))]
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(store.steps, [], 'the second edit waits for the first')
  release()
  await Promise.all(edits)
  assert.equal(store.text, 'two')
  assert.deepEqual(store.steps, ['read zero', 'stored one', 'read one', 'stored two'])
  assert.deepEqual(sent.map(nowAndPrevious), [['one', 'zero'], ['two', 'one']])
})

test('the line takes its place before the settings load, so a slow load cannot swap two edits', async () => {
  const store = editStore('zero')
  const client = clientWith({ settings: null })
  let loads = 0
  const handle = load('messageUpdate').createHandler({
    client,
    // the first edit's load is the slower one
    cacheGuild: async () => { const n = ++loads; for (let i = 0; i < (n === 1 ? 10 : 1); i++) await new Promise(resolve => setImmediate(resolve)); client.guildSettingsCache.g1 = settingsWith() },
    findStored: store.findStored,
    updateStored: store.updateStored,
    send: async () => {},
    logger: fakeLogger()
  })
  await Promise.all([handle({}, edited({ content: 'one' })), handle({}, edited({ content: 'two' }))])
  assert.equal(store.text, 'two')
})

test('edits of different messages do not wait for each other', async () => {
  const reads = []
  const handle = load('messageUpdate').createHandler({
    client: clientWith(),
    cacheGuild: async () => {},
    findStored: async id => { reads.push(id); if (id === 'm1') await new Promise(() => {}); return { id, content: 'old' } },
    updateStored: async () => {},
    send: async () => {},
    logger: fakeLogger()
  })
  handle({}, edited()) // m1's read hangs
  await handle({}, edited({ id: 'm2' }))
  assert.deepEqual(reads, ['m1', 'm2'])
})

test('the line forgets a message once its edits are stored, whatever happened to them', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const handle = load('messageUpdate').createHandler({
    client: clientWith({ settings: settingsWith({ ignored: ['c9'] }) }),
    cacheGuild: async () => {},
    findStored: async id => {
      if (id === 'gone') return null
      if (id === 'broken') throw new Error('db down')
      return { id, content: id === 'same' ? 'new' : 'old' }
    },
    updateStored: async () => { await gate },
    send: async () => {},
    logger: fakeLogger()
  })
  const stored = handle({}, edited())
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(handle.queued(), 1, 'in line until stored')
  await handle({}, edited({ id: 'gone' }))
  await handle({}, edited({ id: 'same' }))
  await assert.rejects(handle({}, edited({ id: 'broken' })), /db down/)
  await handle({}, edited({ id: 'ignored', channelId: 'c9' }))
  release()
  await stored
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(handle.queued(), 0)
})

test('settled() resolves once the edits in line are stored', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const steps = []
  const handle = load('messageUpdate').createHandler({
    client: clientWith(),
    cacheGuild: async () => {},
    findStored: async id => ({ id, content: 'old' }),
    updateStored: async () => { await gate; steps.push('stored') },
    send: async () => {},
    logger: fakeLogger()
  })
  handle({}, edited())
  await new Promise(resolve => setImmediate(resolve))
  const settling = handle.settled().then(() => steps.push('settled'))
  release()
  await settling
  assert.deepEqual(steps, ['stored', 'settled'])
  // The bot's handler, before it is built: nothing to wait for.
  delete require.cache[require.resolve('../src/bot/events/messageUpdate.js')]
  await load('messageUpdate').settled()
})

test('the bot\'s settled() waits for the edits its handler has in line', async () => {
  const path = require('node:path')
  const stub = (relative, exports) => {
    const file = require.resolve(path.join(__dirname, '..', 'src', relative))
    require.cache[file] = { id: file, filename: file, loaded: true, exports }
  }
  let release
  const gate = new Promise(resolve => { release = resolve })
  const steps = []
  stub('bot/utils/cacheGuild.js', async () => {})
  stub('bot/utils/storedMessages.js', { botMessageStore: () => ({ find: async id => ({ id, content: 'old' }) }) })
  stub('db/interfaces/postgres/update.js', { updateMessageByID: async () => { await gate; steps.push('stored') } })
  stub('bot/modules/webhooksender.js', async () => {})
  global.logger = fakeLogger()
  global.bot = clientWith()
  delete require.cache[require.resolve('../src/bot/events/messageUpdate.js')]
  const messageUpdate = load('messageUpdate')
  const handling = messageUpdate.handle({}, edited())
  await new Promise(resolve => setImmediate(resolve))
  const settling = messageUpdate.settled().then(() => steps.push('settled'))
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(steps, [], 'still storing')
  release()
  await settling
  await handling
  delete global.bot
  assert.deepEqual(steps, ['stored', 'settled'])
})
