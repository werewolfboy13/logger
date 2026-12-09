const test = require('node:test')
const assert = require('node:assert/strict')
const { PermissionFlagsBits, PermissionsBitField } = require('discord.js')
const { toFlag, hasChannelPerms, FLAG_NAMES, permissionNames } = require('../src/bot/utils/permissions')

test('eris permission names map to discord.js flags', () => {
  assert.equal(toFlag('manageWebhooks'), PermissionFlagsBits.ManageWebhooks)
  assert.equal(toFlag('viewAuditLog'), PermissionFlagsBits.ViewAuditLog)
  assert.equal(toFlag('viewAuditLogs'), PermissionFlagsBits.ViewAuditLog)
  assert.equal(toFlag('manageGuild'), PermissionFlagsBits.ManageGuild)
})

test('an unknown name throws instead of granting nothing', () => {
  assert.throws(() => toFlag('manageEverything'), /Unknown permission name/)
})

const channelWith = (...flags) => ({ permissionsFor: () => new PermissionsBitField(flags) })

test('hasChannelPerms needs every named permission', () => {
  const channel = channelWith(PermissionFlagsBits.ManageWebhooks)
  assert.equal(hasChannelPerms(channel, 'bot', ['manageWebhooks']), true)
  assert.equal(hasChannelPerms(channel, 'bot', ['manageWebhooks', 'viewAuditLog']), false)
})

test('hasChannelPerms is false when permissions are unknown', () => {
  assert.equal(hasChannelPerms(undefined, 'bot', ['manageWebhooks']), false)
  assert.equal(hasChannelPerms({ permissionsFor: () => null }, 'bot', ['manageWebhooks']), false)
})

test('every discord.js permission flag has a readable name, and the map has no stale names', () => {
  const missing = Object.keys(PermissionFlagsBits).filter(flag => typeof FLAG_NAMES[flag] !== 'string' || !FLAG_NAMES[flag])
  assert.deepEqual(missing, [], 'add these to FLAG_NAMES in src/bot/utils/permissions.js')
  assert.deepEqual(Object.keys(FLAG_NAMES).filter(flag => !(flag in PermissionFlagsBits)), [])
})

test('permissionNames lists readable names in discord.js order, an alias once, and unknown bits by number', () => {
  const { ManageGuild, KickMembers, ManageGuildExpressions } = PermissionFlagsBits
  assert.deepEqual(permissionNames(new PermissionsBitField([ManageGuild, KickMembers])), ['Kick Members', 'Manage Server'])
  // ManageEmojisAndStickers and ManageGuildExpressions are the same bit
  assert.deepEqual(permissionNames(ManageGuildExpressions), ['Manage Expressions'])
  assert.deepEqual(permissionNames(1n << 62n), ['Unknown permission (bit 62)'])
  assert.deepEqual(permissionNames(0n), [])
})
