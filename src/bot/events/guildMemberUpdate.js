const { Events, AuditLogEvent, GuildFeature, PermissionFlagsBits } = require('discord.js')
const markdownEscape = require('markdown-escape')
const { findAuditEntry, changeOf } = require('../utils/auditLog')
const { getAuthorField, getEmbedFooter, idField, reasonText } = require('../utils/embeds')
const { formatUser } = require('../utils/formatUser')
const { logsEvent, canPost } = require('../utils/logSettings')
const { truncate } = require('../utils/messageText')

// An audit entry for the member this recent is this role or timeout change.
const MAX_AGE_MS = 10000

// A member changed. One update can mean several logs, each with its own setting: a nickname
// (guildMemberNickUpdate), passing membership screening (guildMemberVerify), starting or stopping a
// boost (guildMemberBoostUpdate), and roles or a timeout (guildMemberUpdate, with who did it from the
// audit log). So this runs ungated and checks each setting itself.
//
// oldMember is what discord.js had cached. When it had nothing, oldMember is partial: nickname,
// screening and boost changes are then not logged, and the audit log is checked for roles and timeouts.
//
// member is discord.js's cached member, which it changes in place when the next update arrives. What
// is compared is copied first (state), before any wait: a second change during the audit fetch must
// not be taken for part of this one. The old member's roles are copied then too: discord.js works
// out a member's roles from the server's roles each time, so a role deleted during a wait would
// drop out of the old roles and look newly added.
function createHandler ({ client, cacheGuild, send, findEntry = findAuditEntry, now = Date.now, logger }) {
  return async (oldMember, member) => {
    const state = stateOf(member)
    const old = stateOf(oldMember)
    const { guild } = member
    if (!client.guildSettingsCache[guild.id]) await cacheGuild(guild.id)
    const settings = client.guildSettingsCache[guild.id]
    if (!settings) return
    if (settings.isUserIgnored?.(member.id)) return
    const known = !oldMember.partial
    const logs = name => logsEvent(settings, name)
    const author = getAuthorField(member)

    if (known && old.nickname !== state.nickname && logs('guildMemberNickUpdate') && (!member.user.bot || settings.isLogBots())) {
      const name = nickname => `${nickname ?? member.user.globalName ?? member.user.username}`
      await send({
        guildID: guild.id,
        eventName: 'guildMemberNickUpdate',
        embeds: [{
          author,
          description: `<@${member.id}> ${state.nickname ? `(now ${markdownEscape(state.nickname)})` : ''} was updated`,
          fields: [
            { name: 'New Name', value: markdownEscape(name(state.nickname)) },
            { name: 'Old Name', value: markdownEscape(name(old.nickname)) },
            idField({ User: member.id })
          ]
        }]
      })
    }

    if (known && old.pending && !state.pending && guild.features.includes(GuildFeature.MemberVerificationGateEnabled) && logs('guildMemberVerify')) {
      await send({
        guildID: guild.id,
        eventName: 'guildMemberVerify',
        embeds: [{ author, description: `<@${member.id}> (${formatUser(member.user)}: \`${member.id}\`) has verified.`, color: 0x1ced9a }]
      })
    }

    const boosted = state.boosting
    if (known && old.boosting !== boosted && logs('guildMemberBoostUpdate')) {
      await send({
        guildID: guild.id,
        eventName: 'guildMemberBoostUpdate',
        embeds: [{ author, description: `<@${member.id}> has ${boosted ? 'boosted' : 'stopped boosting'} the server.`, color: boosted ? 0x15cc12 : 0xeb4034 }]
      })
    }

    if (!canPost(client, settings, 'guildMemberUpdate')) return
    const oldRoles = old.roles
    const rolesChanged = !known || !sameIds(oldRoles, state.roles)
    const timeoutChanged = !known || activeTimeout(old.until, now()) !== activeTimeout(state.until, now())
    if (!rolesChanged && !timeoutChanged) return

    // Role and timeout changes are logged only with their audit entry (who did it), like upstream:
    // without one, nothing is sent. When only one kind changed, only that type is fetched. When the old
    // member is known, the entry must be this change: two changes moments apart are not both shown as
    // the newer one.
    const isRoleEntry = e => e.action === AuditLogEvent.MemberRoleUpdate && (!known || rolesMatch(e, oldRoles, state.roles))
    const isTimeoutEntry = e => {
      const change = e.action === AuditLogEvent.MemberUpdate && changeOf(e, 'communication_disabled_until')
      if (!change) return false
      if (!known) return true
      const logged = Date.parse(change.new ?? '') || null
      const current = state.until
      // Within a second: the audit log and the gateway may write the time with different precision.
      return logged === null || current === null ? logged === current : Math.abs(logged - current) <= 1000
    }
    const both = rolesChanged && timeoutChanged
    const entry = await findEntry(guild, {
      type: both ? undefined : rolesChanged ? AuditLogEvent.MemberRoleUpdate : AuditLogEvent.MemberUpdate,
      limit: both ? 50 : 25,
      targetId: member.id,
      maxAgeMs: MAX_AGE_MS,
      since: now(),
      matches: e => (rolesChanged && isRoleEntry(e)) || (timeoutChanged && isTimeoutEntry(e))
    }, logger)
    if (!entry) return
    const perpetrator = entry.executor ?? null
    const perpetratorId = perpetrator?.id ?? entry.executorId ?? 'Unknown'
    const footer = perpetrator ? { footer: getEmbedFooter(perpetrator) } : {}

    if (isRoleEntry(entry)) {
      // Role changes made by bots (autoroles, reaction roles) only when the server logs bots.
      if (perpetrator?.bot && !settings.isLogBots()) return
      const { added, removed } = auditRoleChanges(entry, guild)
      if (!added.length && !removed.length) return
      const plus = canUseExternalEmojis(client, guild, settings) ? '<:greenplus:562826499929931776>' : '➕'
      const lines = [...added.map(r => `${plus} **${markdownEscape(r.name)}**`), ...removed.map(r => `:x: **${markdownEscape(r.name)}**`)]
      const firstRole = guild.roles.cache.get((added[0] ?? removed[0]).id)
      await send({
        guildID: guild.id,
        eventName: 'guildMemberUpdate',
        embeds: [{
          author,
          description: `${formatUser(member)} <@${member.id}> was updated`,
          fields: [
            { name: 'Changes', value: truncate(lines.join('\n'), 1000) },
            idField({ User: member.id, Perpetrator: perpetratorId })
          ],
          ...footer,
          color: firstRole?.color || undefined
        }]
      })
      return
    }

    const change = changeOf(entry, 'communication_disabled_until')
    const until = Date.parse(change?.new ?? '') || null
    const wasUntil = Date.parse(change?.old ?? '') || (known ? old.until : null)
    const fields = []
    if (perpetrator) fields.push({ name: 'Timeout Creator', value: formatUser(perpetrator) })
    if (entry.reason) fields.push({ name: 'Reason', value: reasonText(markdownEscape(entry.reason)) })
    if (until) {
      const s = Math.ceil(until / 1000)
      fields.push({ name: 'Expiration', value: `<t:${s}> (<t:${s}:R>)` })
    } else if (wasUntil) {
      const s = Math.ceil(wasUntil / 1000)
      fields.push({ name: 'Expiration', value: `Was until <t:${s}> (<t:${s}:R>)` })
    }
    fields.push(idField({ User: member.id, Perpetrator: perpetratorId }))
    await send({
      guildID: guild.id,
      eventName: 'guildMemberUpdate',
      embeds: [{
        author,
        description: `${formatUser(member)} (<@${member.id}>) ${until ? 'was timed out' : 'had their timeout removed'}`,
        fields,
        ...footer
      }]
    })
  }
}

// What the handler compares, copied from a member as it is now.
function stateOf (member) {
  return {
    nickname: member.nickname,
    pending: member.pending,
    boosting: isBoosting(member),
    roles: new Set(member.roles.cache.keys()),
    until: member.communicationDisabledUntilTimestamp ?? null
  }
}

// The end of a timeout in ms, or null when there is none at `at`. A timeout that has run out stays
// set on the member until it changes, so it counts as none.
function activeTimeout (until, at) {
  return until && until > at ? until : null
}

// Boosting: has the server's booster role, or, where there is none, a boost date. The role is the
// surer sign: discord.js emits no update when only the boost date changes.
function isBoosting (member) {
  const boosterRole = member.guild.roles.premiumSubscriberRole
  return boosterRole ? member.roles.cache.has(boosterRole.id) : Boolean(member.premiumSinceTimestamp)
}

// Whether a role audit entry added and removed exactly the roles that changed (sets of role ids).
function rolesMatch (entry, oldRoles, nowRoles) {
  const ids = key => new Set((changeOf(entry, key)?.new ?? []).map(r => r.id))
  const added = new Set([...nowRoles].filter(id => !oldRoles.has(id)))
  const removed = new Set([...oldRoles].filter(id => !nowRoles.has(id)))
  return sameIds(ids('$add'), added) && sameIds(ids('$remove'), removed)
}

function sameIds (a, b) {
  return a.size === b.size && [...a].every(id => b.has(id))
}

// The audit entry lists roles as { id, name }; the current name is shown when the role still exists.
function auditRoleChanges (entry, guild) {
  const named = r => ({ id: r.id, name: guild.roles.cache.get(r.id)?.name ?? r.name ?? r.id })
  return {
    added: (changeOf(entry, '$add')?.new ?? []).map(named),
    removed: (changeOf(entry, '$remove')?.new ?? []).map(named)
  }
}

// Webhook messages may show emojis from other servers when @everyone may use them in the log channel.
function canUseExternalEmojis (client, guild, settings) {
  const channel = client.channels.cache.get(settings.getEventByName('guildMemberUpdate'))
  return Boolean(channel?.permissionsFor?.(guild.roles.everyone)?.has(PermissionFlagsBits.UseExternalEmojis))
}

let handler = null
module.exports = {
  on: Events.GuildMemberUpdate,
  createHandler,
  handle: (...args) => {
    handler ??= createHandler({
      client: global.bot,
      cacheGuild: require('../utils/cacheGuild'),
      send: require('../modules/webhooksender'),
      logger: global.logger
    })
    return handler(...args)
  }
}
