const Sentry = require('@sentry/node')
const { missingEnv, retentionDays } = require('./config')
const { sentryOptions } = require('../miscellaneous/sentryOptions')
const { isTransient } = require('./discordErrors')

// Errors Discord produces under load that are not worth logging: Missing Permissions (50013), and
// Discord failing, timing out or dropping the connection.
const IGNORED_ERRORS = ['global ratelimit']
const isIgnored = e => {
  if (e?.code === 50013 || isTransient(e)) return true
  const message = e?.message ?? String(e)
  return IGNORED_ERRORS.some(text => message.includes(text))
}

async function init () {
  const missing = missingEnv(process.env)
  if (missing.length) {
    console.error(`Missing required environment variables: ${missing.join(', ')}. Set them in .env (see env.example).`)
    process.exit(1)
  }

  if (process.env.SENTRY_URI) {
    Sentry.init(sentryOptions({ dsn: process.env.SENTRY_URI, maxBreadcrumbs: 1 }))
  } else {
    global.logger.warn('No Sentry URI provided. Error logging will be restricted to messages only.')
  }

  global.logger.info('Logger is starting up...')

  // Required here, after the environment check: these modules read it when loaded.
  const { createClient } = require('./client')
  const { setupLifecycle } = require('./lifecycle')
  const sendLog = require('./modules/webhooksender')
  const { startBot } = require('./startup')
  const { generateTables } = require('../miscellaneous/generateDB')
  const cacheGuildInfo = require('./utils/cacheGuildSettings')
  const addBotListeners = require('./utils/addbotlisteners')
  const pgPool = require('../db/clients/postgres')
  const batcher = require('../db/messageBatcher')
  const { createPruner } = require('../db/messagePruner')
  const { botMessageStore } = require('./utils/storedMessages')
  const pruner = createPruner({ pool: pgPool, days: retentionDays(process.env, global.logger), logger: global.logger })

  global.redis = require('../db/clients/redis')
  const client = createClient()
  global.bot = client
  client.ignoredChannels = []
  client.guildSettingsCache = {}

  // Edits still being read and stored by messageUpdate, then the UPDATEs they queued.
  const messageUpdate = require('./events/messageUpdate')
  const { updateMessageByID } = require('../db/interfaces/postgres/update')
  const settleEdits = async () => {
    await messageUpdate.settled()
    await updateMessageByID.settled()
  }
  const { shutdown } = setupLifecycle({ client, batcher, messageStore: botMessageStore(), pruner, pgPool, redis: global.redis, logger: global.logger, flushLogs: sendLog.flushQueued, settleEdits, finishDelayed: require('./modules/delayedWork').botDelayedWork().finish })
  // Other code (logger.fatal, a failed startup) shuts down through this too.
  global.shutdown = shutdown

  await startBot({
    client,
    token: process.env.BOT_TOKEN,
    prepare: [generateTables, () => pruner.start(), cacheGuildInfo, () => addBotListeners(client, global.logger)],
    shutdown,
    logger: global.logger,
    webhook: global.webhook
  })
}

// Starts the bot: the root index.js calls this. Kept out of module load so a test can call init().
function main () {
  require('dotenv').config()

  process.on('unhandledRejection', e => {
    if (!isIgnored(e)) {
      // Sentry already captures these, so this only logs.
      global.logger.error_nosentry(e)
    }
  })

  process.on('uncaughtException', e => {
    if (!isIgnored(e)) {
      global.logger.error_nosentry(e)
      Sentry.captureException(e?.stack ?? e, { level: 'fatal' })
    }
  })

  init().catch(e => {
    global.logger.error_nosentry('Startup failed:', e)
    if (global.shutdown) global.shutdown('Startup failed', { exitCode: 1 })
    else process.exit(1)
  })
}

module.exports = { init, main, isIgnored }
