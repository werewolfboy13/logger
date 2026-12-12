const sa = require('superagent')
const { MessageFlags } = require('discord.js')
const { pasteConfig } = require('../config')
const { EMBED_COLORS } = require('../utils/constants')
const { getEmbedFooter, getAuthorField } = require('../utils/embeds')
const { formatUser, avatarOf } = require('../utils/formatUser')

const MIN_ARCHIVE = 5
const MAX_ARCHIVE = 1000
const PAGE_SIZE = 100

async function fetchMessages (channel, amount) {
  const collected = []
  let before
  while (collected.length < amount) {
    const limit = Math.min(PAGE_SIZE, amount - collected.length)
    const page = await channel.messages.fetch(before ? { limit, before } : { limit })
    const batch = [...page.values()]
    if (!batch.length) break
    collected.push(...batch)
    before = batch[batch.length - 1].id
    if (batch.length < limit) break
  }
  return collected.reverse()
}

function formatArchive (messages) {
  return messages
    .filter(m => !m.applicationId)
    .map(m => {
      const embeds = m.embeds?.length ? `{"embeds": [${m.embeds.map(e => JSON.stringify(e))}]}` : ''
      const firstAttachment = m.attachments?.first?.() ?? (Array.isArray(m.attachments) ? m.attachments[0] : null)
      const attachment = firstAttachment ? ` =====> Attachment: ${firstAttachment.name ?? firstAttachment.filename}:${firstAttachment.url}` : ''
      return `${formatUser(m.author)} (${m.author.id}) | ${new Date(m.createdTimestamp)}: ${m.content || ''} | ${embeds} | ${attachment}`
    })
    .join('\r\n')
}

async function uploadPaste (paste, content, http = sa) {
  let req = http.post(paste.endpoint).set('Content-Type', 'text/plain')
  if (paste.token) req = req.set('Authorization', paste.token)
  const res = await req.send(content)
  if (res.statusCode !== 200 || !res.body?.key) {
    throw new Error(`Paste server returned status ${res.statusCode}`)
  }
  return `${paste.baseUrl}/${res.body.key}.txt`
}

module.exports = {
  name: 'archive',
  botPerms: ['readMessageHistory'],
  userPerms: ['readMessageHistory', 'manageMessages'],
  fetchMessages,
  formatArchive,
  uploadPaste,
  func: async (interaction, ctx = {}) => {
    const client = ctx.client ?? global.bot
    const logger = ctx.logger ?? global.logger
    const env = ctx.env ?? process.env
    const http = ctx.http ?? sa
    const amount = interaction.options.getInteger('amount')

    if (!Number.isInteger(amount) || amount < MIN_ARCHIVE || amount > MAX_ARCHIVE) {
      await interaction.reply({
        embeds: [{
          title: 'Unsuccessful',
          description: `Amount must be between ${MIN_ARCHIVE} and ${MAX_ARCHIVE}.`,
          thumbnail: { url: avatarOf(interaction.user, 64) },
          color: EMBED_COLORS.RED,
          footer: getEmbedFooter(client.user),
          author: getAuthorField(interaction.user)
        }],
        flags: MessageFlags.Ephemeral
      })
      return
    }

    await interaction.deferReply()
    const fetchedMessages = await fetchMessages(interaction.channel, amount)
    const pasteString = formatArchive(fetchedMessages)
    const paste = pasteConfig(env)

    if (paste.endpoint) {
      try {
        const url = await uploadPaste(paste, pasteString || 'No messages were able to be archived', http)
        await interaction.editReply({
          embeds: [{
            title: 'Success',
            description: `Archived ${fetchedMessages.length} messages: ${url}`,
            thumbnail: { url: avatarOf(interaction.user, 64) },
            color: EMBED_COLORS.GREEN,
            footer: getEmbedFooter(client.user),
            author: getAuthorField(interaction.user)
          }]
        })
      } catch (e) {
        logger?.error?.('Failed to upload archive paste:', e)
        await interaction.editReply({
          embeds: [{
            title: 'Error',
            description: 'Failed to upload archive to the configured paste server.',
            thumbnail: { url: avatarOf(interaction.user, 64) },
            color: EMBED_COLORS.RED,
            footer: getEmbedFooter(client.user),
            author: getAuthorField(interaction.user)
          }]
        })
      }
      return
    }

    await interaction.editReply({
      embeds: [{
        title: 'Success',
        description: `Archived ${fetchedMessages.length} messages`,
        thumbnail: { url: avatarOf(interaction.user, 64) },
        color: EMBED_COLORS.GREEN,
        footer: getEmbedFooter(client.user),
        author: getAuthorField(interaction.user)
      }],
      files: [{
        attachment: Buffer.from(pasteString || 'No messages were able to be archived', 'utf8'),
        name: 'archive.txt'
      }]
    })
  }
}
