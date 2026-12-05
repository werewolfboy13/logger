const { formatUser, avatarOf } = require('./formatUser')
const { truncate } = require('./messageText')

module.exports = {
  getEmbedFooter (user) {
    return { text: formatUser(user), icon_url: avatarOf(user, 64) }
  },
  getAuthorField (user) {
    return { name: formatUser(user), icon_url: avatarOf(user) }
  },
  // "name (id) <@id>", and a line saying it is a bot. Accepts a User or a GuildMember.
  userInfo (who) {
    const user = who.user ?? who
    return `${formatUser(who)} (${user.id}) <@${user.id}>${user.bot ? '\nIs a bot' : ''}`
  },
  // The ID field: an ini block of name = id lines.
  idField (ids) {
    return { name: 'ID', value: `\`\`\`ini\n${Object.entries(ids).map(([k, v]) => `${k} = ${v}`).join('\n')}\`\`\`` }
  },
  // An audit-log reason, cut to fit an embed field, or 'None provided'.
  reasonText (reason) {
    return reason ? truncate(reason, 1000) : 'None provided'
  },
  // A time as Discord shows it: the full date, then how long ago.
  timeAndAgo (ms) {
    const s = Math.round(ms / 1000)
    return `<t:${s}:F> (<t:${s}:R>)`
  }
}
