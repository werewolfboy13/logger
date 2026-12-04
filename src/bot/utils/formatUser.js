// How the bot shows a user in logs: discord.js's tag (`name` for migrated accounts, `name#1234` for
// bots and old accounts), plus the server nickname or display name when it differs from the name.
// Accepts a User or a GuildMember. A partial user (only the ID known) shows as its ID.
function formatUser (who) {
  if (!who) return 'Unknown user'
  const user = who.user ?? who
  if (!user.tag) return `Unknown user (${user.id ?? 'no ID'})`
  const shown = who.nickname ?? user.globalName
  return shown && shown !== user.username ? `${user.tag} (${shown})` : user.tag
}

// The avatar shown next to a user: the server avatar for a member, else the user's, else Discord's
// default. discord.js's avatarURL() returns null without a custom avatar, displayAvatarURL() does not.
function avatarOf (who, size) {
  if (typeof who?.displayAvatarURL !== 'function') return undefined
  return who.displayAvatarURL({ extension: 'png', ...(size ? { size } : {}) })
}

module.exports = { formatUser, avatarOf }
