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
  },
  // The fields that fit one embed, for logs with a field per role or overwrite: Discord refuses the
  // whole log past 25 fields or 6,000 characters. used: the characters the rest of the embed takes;
  // slots: how many fields may be used (leave room for fields added after). What does not fit is
  // replaced by one field saying how many were left out.
  fitFields (fields, { used = 0, slots = 25 } = {}) {
    const NOTE = 60 // room kept for the note
    const kept = []
    let total = used
    for (const [i, field] of fields.entries()) {
      const size = field.name.length + String(field.value).length
      const last = i === fields.length - 1
      if (kept.length >= (last ? slots : slots - 1) || total + size > 5900 - (last ? 0 : NOTE)) {
        kept.push({ name: 'Not shown', value: `${fields.length - i} more did not fit in this log` })
        return kept
      }
      kept.push(field)
      total += size
    }
    return kept
  },
  // The characters an embed's text takes, toward Discord's 6,000.
  embedSize (embed) {
    return (embed.title?.length ?? 0) + (embed.description?.length ?? 0) + (embed.author?.name?.length ?? 0) +
      (embed.footer?.text?.length ?? 0) + (embed.fields ?? []).reduce((n, f) => n + f.name.length + String(f.value).length, 0)
  }
}
