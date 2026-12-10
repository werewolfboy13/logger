// Shared by the role and channel logs.
const { OverwriteType, PermissionFlagsBits } = require('discord.js')
const { permissionNames } = require('./permissions')
const { truncate } = require('./messageText')

// A role's colour as a number (0 when it has none). discord.js 14.28 keeps it in colors.primaryColor;
// color is the deprecated name.
function colorOf (role) {
  return role?.colors?.primaryColor ?? role?.color ?? 0
}

// 0x00ff00 -> '#00ff00'
function intToHex (num) {
  return `#${((num ?? 0) & 0xffffff).toString(16).padStart(6, '0')}`
}

// One field per role overwrite on a channel, with the permissions it allows, as upstream listed them
// for created and deleted channels. Like upstream, @everyone, member overwrites and overwrites for
// roles no longer cached are left out, and denied permissions are not listed.
function roleOverwriteFields (channel) {
  const fields = []
  for (const overwrite of channel.permissionOverwrites?.cache?.values() ?? []) {
    if (overwrite.type !== OverwriteType.Role || overwrite.id === channel.guild.id) continue
    const role = channel.guild.roles.cache.get(overwrite.id)
    if (!role) continue
    fields.push({
      name: truncate(role.name, 256),
      value: truncate(`Type: role\nPermissions: ${permissionNames(overwrite.allow).join(', ')}`, 1000)
    })
  }
  return fields
}

// Webhook messages may show emojis from other servers when @everyone may use them in the log channel.
// An uncached log channel falls back to what the @everyone role allows.
function canUseExternalEmojis (client, guild, logChannelId) {
  const everyone = guild.roles.everyone
  const channel = client.channels?.cache?.get(logChannelId)
  const perms = channel?.permissionsFor?.(everyone) ?? everyone?.permissions
  return Boolean(perms?.has?.(PermissionFlagsBits.UseExternalEmojis))
}

module.exports = { colorOf, intToHex, roleOverwriteFields, canUseExternalEmojis }
