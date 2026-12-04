const test = require('node:test')
const assert = require('node:assert/strict')
const { User } = require('discord.js')
const { createClient } = require('../src/bot/client')
const { formatUser, avatarOf } = require('../src/bot/utils/formatUser')
const { getEmbedFooter, getAuthorField } = require('../src/bot/utils/embeds')

const client = createClient()
const user = data => new User(client, { discriminator: '0', avatar: null, ...data })

test('a migrated user shows as the username, plus the display name when it differs', () => {
  assert.equal(formatUser(user({ id: '1', username: 'alice' })), 'alice')
  assert.equal(formatUser(user({ id: '1', username: 'alice', global_name: 'alice' })), 'alice')
  assert.equal(formatUser(user({ id: '1', username: 'alice', global_name: 'Alice W' })), 'alice (Alice W)')
})

test('a bot or old account keeps its discriminator', () => {
  assert.equal(formatUser(user({ id: '2', username: 'Logger', discriminator: '1234', bot: true })), 'Logger#1234')
})

test('a member shows its server nickname', () => {
  const member = { user: user({ id: '1', username: 'alice', global_name: 'Alice W' }), nickname: 'Al' }
  assert.equal(formatUser(member), 'alice (Al)')
  assert.equal(formatUser({ ...member, nickname: null }), 'alice (Alice W)')
})

test('a partial user, known only by ID, shows the ID', () => {
  const partial = client.users._add({ id: '3' }, false)
  assert.equal(partial.tag, null)
  assert.equal(formatUser(partial), 'Unknown user (3)')
  assert.equal(formatUser(null), 'Unknown user')
})

test('avatars fall back to Discord\'s default avatar, never null', () => {
  const u = user({ id: '175928847299117063', username: 'alice' })
  assert.match(avatarOf(u, 64), /^https:\/\/cdn\.discordapp\.com\/embed\/avatars\/\d\.png/)
  assert.match(avatarOf(user({ id: '1', username: 'b', avatar: 'abc' }), 64), /avatars\/1\/abc\.png\?size=64$/)
  assert.equal(avatarOf({}), undefined)
})

test('embed footers and authors use formatUser and the avatar', () => {
  const u = user({ id: '1', username: 'alice', global_name: 'Alice W' })
  assert.deepEqual(getEmbedFooter(u), { text: 'alice (Alice W)', icon_url: avatarOf(u, 64) })
  assert.deepEqual(getAuthorField(u), { name: 'alice (Alice W)', icon_url: avatarOf(u) })
})
