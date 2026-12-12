const sa = require('superagent')
const { MessageFlags } = require('discord.js')
const { pasteConfig, archiveMaxMessages } = require('../config')
const { EMBED_COLORS } = require('../utils/constants')
const { getEmbedFooter, getAuthorField } = require('../utils/embeds')
const { formatUser, avatarOf } = require('../utils/formatUser')

const MIN_ARCHIVE = 5
const PAGE_SIZE = 100
const PROGRESS_STEP = 1000

async function fetchMessages (channel, amount, interactionId = null, onProgress = null) {
  const collected = []
  let before
  let nextProgress = PROGRESS_STEP
  while (collected.length < amount) {
    const remaining = amount - collected.length
    // Fetch one extra on the first page when skipping our own deferred thinking message so a
    // request for N messages does not need a second round-trip for 1 remaining message.
    const limit = Math.min(PAGE_SIZE, !before && interactionId ? remaining + 1 : remaining)
    const page = await channel.messages.fetch(before ? { limit, before } : { limit })
    const batch = [...page.values()]
    if (!batch.length) break
    for (const msg of batch) {
      if (interactionId && (msg.interactionMetadata?.id === interactionId || msg.interaction?.id === interactionId)) continue
      collected.push(msg)
      if (collected.length >= amount) break
    }
    if (onProgress && amount > PROGRESS_STEP && collected.length >= nextProgress && collected.length < amount) {
      nextProgress += PROGRESS_STEP
      await onProgress(collected.length, amount)
    }
    before = batch[batch.length - 1].id
    if (batch.length < limit) break
  }
  return collected.reverse()
}

function formatArchive (messages) {
  return messages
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
    const maxArchive = archiveMaxMessages(env, logger)

    if (!Number.isInteger(amount) || amount < MIN_ARCHIVE || amount > maxArchive) {
      await interaction.reply({
        embeds: [{
          title: 'Unsuccessful',
          description: `Amount must be between ${MIN_ARCHIVE} and ${maxArchive}.`,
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
    const onProgress = (done, total) => interaction.editReply({
      content: `Archiving messages... (${done} / ${total})`
    }).catch(() => {})
    const fetchedMessages = await fetchMessages(interaction.channel, amount, interaction.id, onProgress)
    const archivable = fetchedMessages.filter(m => !m.applicationId)
    const pasteString = formatArchive(archivable)
    const paste = pasteConfig(env)

    if (paste.endpoint && paste.baseUrl) {
      try {
        const url = await uploadPaste(paste, pasteString || 'No messages were able to be archived', http)
        await interaction.editReply({
          content: null,
          embeds: [{
            title: 'Success',
            description: `Archived ${archivable.length} messages: ${url}`,
            thumbnail: { url: avatarOf(interaction.user, 64) },
            color: EMBED_COLORS.GREEN,
            footer: getEmbedFooter(client.user),
            author: getAuthorField(interaction.user)
          }]
        })
      } catch (e) {
        logger?.error?.('Failed to upload archive paste:', e)
        await interaction.editReply({
          content: null,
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

    const attachment = Buffer.from(pasteString || 'No messages were able to be archived', 'utf8')
    try {
      await interaction.editReply({
        content: null,
        embeds: [{
          title: 'Success',
          description: `Archived ${archivable.length} messages`,
          thumbnail: { url: avatarOf(interaction.user, 64) },
          color: EMBED_COLORS.GREEN,
          footer: getEmbedFooter(client.user),
          author: getAuthorField(interaction.user)
        }],
        files: [{
          attachment,
          name: 'archive.txt'
        }]
      })
    } catch (e) {
      logger?.error?.('Failed to attach archive file:', e)
      const tooLarge = e?.code === 40005 || e?.status === 413
      await interaction.editReply({
        content: null,
        embeds: [{
          title: 'Error',
          description: tooLarge
            ? `The archive (${archivable.length} messages, ${(attachment.length / (1024 * 1024)).toFixed(1)} MB) is too large to upload as a Discord attachment. Try a smaller amount or configure a paste server.`
            : 'Failed to upload the archive attachment. Please try again.',
          thumbnail: { url: avatarOf(interaction.user, 64) },
          color: EMBED_COLORS.RED,
          footer: getEmbedFooter(client.user),
          author: getAuthorField(interaction.user)
        }]
      })
    }
  }
}
