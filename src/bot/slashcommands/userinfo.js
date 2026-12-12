const { MessageFlags } = require('discord.js')
const { EMBED_COLORS } = require('../utils/constants')
const { formatUser, avatarOf } = require('../utils/formatUser')
const { toFlag } = require('../utils/permissions')
const { truncate } = require('../utils/messageText')

const NOTABLE_PERMISSIONS = [
  ['kickMembers', 'kickMembers'],
  ['banMembers', 'banMembers'],
  ['administrator', 'administrator'],
  ['manageChannels', 'manageChannels'],
  ['manageGuild', 'manageGuild'],
  ['manageMessages', 'manageMessages'],
  ['manageRoles', 'manageRoles'],
  ['manageEmojisAndStickers', 'manageEmojis'],
  ['manageWebhooks', 'manageWebhooks'],
  ['voicePrioritySpeaker', 'prioritySpeaker']
]

module.exports = {
  name: 'userinfo',
  func: async (interaction) => {
    const guild = interaction.guild
    if (!guild) return

    const targetUser = interaction.options.getUser('user')
    let member = interaction.member
    if (targetUser) {
      member = interaction.options.getMember('user') ?? guild.members?.cache?.get(targetUser.id) ?? null
      if (!member) {
        await interaction.reply({
          content: 'That user is not a member of this server.',
          flags: MessageFlags.Ephemeral
        })
        return
      }
    }

    const perms = []
    for (const [flagName, label] of NOTABLE_PERMISSIONS) {
      if (member.permissions?.has?.(toFlag(flagName))) {
        perms.push(`\`${label}\``)
      }
    }

    const roles = [...(member.roles?.cache?.values() ?? [])]
      .filter(r => r.id !== guild.id)
      .sort((a, b) => b.position - a.position)

    const user = member.user
    const joinedSec = member.joinedTimestamp ? Math.round(member.joinedTimestamp / 1000) : null
    const createdSec = Math.round((user.createdTimestamp ?? (Number(BigInt(user.id) >> 22n) + 1420070400000)) / 1000)
    const roleList = roles.length ? truncate(roles.map(r => `\`${r.name}\``).join(', '), 1000) : 'None'

    const fields = [{
      name: 'Name',
      value: `${formatUser(user)} ${member.nickname ? `(**${member.nickname}**)` : ''} (${user.id})`
    }, {
      name: 'Join Date',
      value: joinedSec ? `<t:${joinedSec}:F> (<t:${joinedSec}:R>)` : 'Unknown'
    }, {
      name: 'Creation Date',
      value: `<t:${createdSec}:F>`
    }, {
      name: 'Roles',
      value: roleList
    }, {
      name: 'Notable Permissions',
      value: perms.length !== 0 ? perms.join(', ') : 'None'
    }]

    await interaction.reply({
      embeds: [{
        color: roles.length !== 0 && roles[0].color ? roles[0].color : EMBED_COLORS.PURPLED_BLUE,
        thumbnail: { url: avatarOf(user, 64) },
        fields
      }]
    })
  }
}
