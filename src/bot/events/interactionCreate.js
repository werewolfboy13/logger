const fs = require('fs')
const path = require('path')
const { Events, MessageFlags } = require('discord.js')
const { isCreator } = require('../config')
const { EMBED_COLORS } = require('../utils/constants')
const { getEmbedFooter, getAuthorField } = require('../utils/embeds')
const { formatUser, avatarOf } = require('../utils/formatUser')
const { missingPerms } = require('../utils/permissions')
const defaultCacheGuild = require('../utils/cacheGuild')

const COMMANDS_DIR = path.join(__dirname, '..', 'slashcommands')

function loadCommands (dir = COMMANDS_DIR, reload = false) {
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.js')).sort()
  return files.map(filename => {
    const full = path.join(dir, filename)
    if (reload) delete require.cache[require.resolve(full)]
    return require(full)
  })
}

// Tracks pending component interactions (select menus, confirmation buttons) locked to one user.
// Each waiter accepts one customId or an array of customIds (e.g. Confirm + Cancel) and cleans up
// all of them as soon as any one matches, times out, or clearPending() runs.
function createComponentWaiter () {
  const pending = new Map() // customId -> entry

  function removeEntry (entry) {
    if (entry.timer) clearTimeout(entry.timer)
    for (const id of entry.ids) {
      if (pending.get(id) === entry) pending.delete(id)
    }
  }

  function awaitComponent (customIds, userId, timeoutMs = 60000) {
    const ids = [...new Set(Array.isArray(customIds) ? customIds : [customIds])]
    return new Promise((resolve, reject) => {
      const entry = { ids, userId, resolve, reject, timer: null }
      entry.timer = setTimeout(() => {
        removeEntry(entry)
        reject(new Error(`Component ${ids.join(', ')} did not receive a response.`))
      }, timeoutMs)
      entry.timer.unref?.()
      for (const id of ids) {
        const previous = pending.get(id)
        if (previous && previous !== entry) {
          removeEntry(previous)
          previous.reject(new Error('Component waiter replaced.'))
        }
        pending.set(id, entry)
      }
    })
  }

  function match (customId) {
    return pending.get(customId) ?? null
  }

  function consume (entry, interaction) {
    removeEntry(entry)
    entry.resolve(interaction)
  }

  function clearPending () {
    for (const entry of new Set(pending.values())) {
      removeEntry(entry)
      entry.reject(new Error('Component waiter cleared.'))
    }
  }

  return { awaitComponent, match, consume, clearPending, size: () => pending.size }
}

const defaultWaiter = createComponentWaiter()

async function safeEphemeralReply (interaction, payload) {
  const body = typeof payload === 'string'
    ? { content: payload, flags: MessageFlags.Ephemeral }
    : { ...payload, flags: MessageFlags.Ephemeral }
  try {
    if (interaction.replied || interaction.deferred) {
      await interaction.followUp(body)
    } else {
      await interaction.reply(body)
    }
  } catch {}
}

function createHandler ({
  client,
  logger,
  env = process.env,
  commands = null,
  reloadCommands = () => loadCommands(COMMANDS_DIR, true),
  waiter = defaultWaiter,
  cacheGuild = defaultCacheGuild
}) {
  let slashCommands = commands ?? loadCommands()

  return async function handleInteraction (interaction) {
    const appId = client.application?.id ?? client.user?.id
    if (appId && interaction.applicationId && interaction.applicationId !== appId) return

    if (interaction.isMessageComponent?.()) {
      const entry = waiter.match(interaction.customId)
      if (!entry) {
        await safeEphemeralReply(interaction, 'This menu or button has expired. Please run the command again.')
        return
      }
      if (interaction.user.id !== entry.userId) {
        await safeEphemeralReply(interaction, 'Only the person who ran this command can use this.')
        return
      }
      waiter.consume(entry, interaction)
      return
    }

    if (!interaction.isChatInputCommand?.()) return

    if (!interaction.inGuild?.() || !interaction.guild) {
      await safeEphemeralReply(interaction, 'Logger commands can only be used in a server.')
      return
    }

    if (interaction.commandName === 'reloadinteractions') {
      if (!isCreator(interaction.user.id, env)) {
        await safeEphemeralReply(interaction, 'This command is only available to the bot owner.')
        return
      }
      try {
        slashCommands = reloadCommands()
        await safeEphemeralReply(interaction, 'Reloaded slash commands.')
      } catch (e) {
        logger.error('Failed to reload slash commands:', e)
        await safeEphemeralReply(interaction, 'Failed to reload slash commands.')
      }
      return
    }

    const command = slashCommands.find(c => c.name === interaction.commandName)
    if (!command) return

    if (command.type === 'creator' && !isCreator(interaction.user.id, env)) {
      await safeEphemeralReply(interaction, 'This command is only available to the bot owner.')
      return
    }

    if (command.noThread && interaction.channel?.isThread?.()) {
      await safeEphemeralReply(interaction, {
        embeds: [{
          title: 'Unable to run',
          color: EMBED_COLORS.YELLOW_ORANGE,
          description: `__${command.name}__ cannot be run in a thread.`,
          footer: getEmbedFooter(client.user),
          author: getAuthorField(interaction.user),
          thumbnail: { url: avatarOf(interaction.user, 64) }
        }]
      })
      return
    }

    if (command.userPerms?.length) {
      const missing = missingPerms(interaction.channel, interaction.user.id, command.userPerms, interaction.memberPermissions)
      if (!missing || missing.length) {
        const list = (missing ?? command.userPerms).map(perm => `\`${perm}\``).join(', ')
        await safeEphemeralReply(interaction, {
          embeds: [{
            title: 'Missing Permissions',
            color: EMBED_COLORS.YELLOW_ORANGE,
            description: `You are missing the following permissions to run ${command.name}: ${list}`,
            footer: getEmbedFooter(client.user),
            author: getAuthorField(interaction.user),
            thumbnail: { url: avatarOf(interaction.user, 64) }
          }]
        })
        return
      }
    }

    if (command.botPerms?.length) {
      const missing = missingPerms(interaction.channel, client.user.id, command.botPerms, interaction.appPermissions)
      if (!missing || missing.length) {
        const list = (missing ?? command.botPerms).map(perm => `\`${perm}\``).join(', ')
        await safeEphemeralReply(interaction, {
          embeds: [{
            title: 'Bot Missing Permissions',
            color: EMBED_COLORS.YELLOW_ORANGE,
            description: `I need the following permissions to run ${command.name}: ${list}`,
            footer: getEmbedFooter(client.user),
            author: getAuthorField(interaction.user),
            thumbnail: { url: avatarOf(client.user, 64) }
          }]
        })
        return
      }
    }

    const guild = interaction.guild
    logger.info(`${formatUser(interaction.user)} (${interaction.user.id}) in ${interaction.channelId} sent /${command.name}. The guild is called "${guild.name}", owned by ${guild.ownerId} and has ${guild.memberCount} members.`)

    try {
      await command.func(interaction, {
        client,
        logger,
        env,
        awaitComponent: waiter.awaitComponent,
        cacheGuild
      })
    } catch (commandError) {
      logger.error(commandError)
      await safeEphemeralReply(interaction, 'Something went wrong while running that command.')
    }
  }
}

let handler = null
module.exports = {
  on: Events.InteractionCreate,
  createHandler,
  createComponentWaiter,
  loadCommands,
  awaitComponent: (...args) => defaultWaiter.awaitComponent(...args),
  clearPending: () => defaultWaiter.clearPending(),
  handle: (...args) => {
    handler ??= createHandler({ client: global.bot, logger: global.logger })
    return handler(...args)
  }
}
