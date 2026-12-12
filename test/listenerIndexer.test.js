const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const listenerIndexer = require('../src/miscellaneous/listenerIndexer')

test('only events that declare "on" are registered; the rest are reported as skipped', () => {
  const { ported, skipped } = listenerIndexer(path.join(__dirname, 'fixtures', 'events'))
  assert.deepEqual(ported.map(e => e.on), ['shardReady'])
  assert.deepEqual(skipped, ['unported.js'])
})

function dirWith (source) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'events-'))
  fs.writeFileSync(path.join(dir, 'bad.js'), source)
  return dir
}

test('a ported event without a handle function is an error', () => {
  const dir = dirWith("module.exports = { on: 'shardReady' }")
  assert.throws(() => listenerIndexer(dir), /no handle function/)
  fs.rmSync(dir, { recursive: true })
})

test('a server log without settingsName is an error', () => {
  const dir = dirWith("module.exports = { on: 'guildBanAdd', guildId: () => 'g', handle: async () => {} }")
  assert.throws(() => listenerIndexer(dir), /no settingsName/)
  fs.rmSync(dir, { recursive: true })
})

test('the real events folder loads: every event file is ported to discord.js', () => {
  process.env.AES_KEY = process.env.AES_KEY || 'test-key'
  const { ported, skipped } = listenerIndexer()
  const { Events } = require('discord.js')
  assert.deepEqual(ported.map(e => e.on).sort(), [
    Events.ClientReady, Events.Error, Events.ShardDisconnect, Events.ShardReady,
    Events.ShardReconnecting, Events.ShardResume, Events.ShardError, Events.Warn,
    Events.MessageCreate, Events.MessageDelete, Events.MessageUpdate, Events.MessageBulkDelete,
    Events.GuildBanAdd, Events.GuildBanRemove, Events.GuildMemberAdd, Events.GuildMemberRemove,
    Events.GuildMemberUpdate, Events.InviteCreate, Events.InviteDelete, Events.GuildCreate, Events.GuildDelete,
    Events.GuildRoleCreate, Events.GuildRoleDelete, Events.GuildRoleUpdate, Events.ChannelCreate, Events.ChannelDelete,
    Events.ChannelUpdate, Events.GuildUpdate,
    // one file per stored setting: voiceChannelJoin, voiceChannelLeave, voiceChannelSwitch, voiceStateUpdate
    Events.VoiceStateUpdate, Events.VoiceStateUpdate, Events.VoiceStateUpdate, Events.VoiceStateUpdate,
    Events.GuildEmojiCreate, Events.GuildEmojiDelete, Events.GuildEmojiUpdate,
    Events.InteractionCreate
  ].sort())
  assert.deepEqual(skipped, [])
})
