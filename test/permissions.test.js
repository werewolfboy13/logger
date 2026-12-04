const test = require('node:test')
const assert = require('node:assert/strict')
const { PermissionFlagsBits, PermissionsBitField } = require('discord.js')
const { toFlag, hasChannelPerms } = require('../src/bot/utils/permissions')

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
