const Sentry = require('@sentry/node')
const { missingEnv } = require('./config')

require('dotenv').config()

// Errors Discord produces under load that are not worth logging.
const IGNORED_ERRORS = ['[50013]', 'Request timed out', '500 INTERNAL SERVER ERROR', '503 Service Temporarily Unavailable', 'global ratelimit', 'hang up']
const isIgnored = e => {
  const message = e?.message ?? String(e)
  return IGNORED_ERRORS.some(text => message.includes(text))
}

async function init () {
  const missing = missingEnv(process.env)
  if (missing.length) {
    console.error(`Missing required environment variables: ${missing.join(', ')}. Set them in .env (see .env.example).`)
    process.exit(1)
  }

  if (process.env.SENTRY_URI) {
    Sentry.init({ dsn: process.env.SENTRY_URI, maxBreadcrumbs: 1 })
  } else {
    global.logger.warn('No Sentry URI provided. Error logging will be restricted to messages only.')
  }

  global.logger.info('Logger is starting up...')

  // Required here, after the environment check: these modules read it when loaded.
  const { createClient } = require('./client')
  const { setupLifecycle } = require('./lifecycle')
  const { loginGuidance } = require('./discordErrors')
  const { generateTables } = require('../miscellaneous/generateDB')
  const cacheGuildInfo = require('./utils/cacheGuildSettings')
  const addBotListeners = require('./utils/addbotlisteners')
  const pgPool = require('../db/clients/postgres')
  const batcher = require('../db/messageBatcher')

  global.redis = require('../db/clients/redis')
  const client = createClient()
  global.bot = client
  client.ignoredChannels = []
  client.guildSettingsCache = {}

  const { shutdown } = setupLifecycle({ client, batcher, pgPool, redis: global.redis, logger: global.logger })
  // Other code (logger.fatal, a failed startup) shuts down through this too.
  global.shutdown = shutdown

  await generateTables()
  await cacheGuildInfo()
  addBotListeners(client, global.logger)

  // logger.fatal during the steps above starts a shutdown; do not log in then.
  if (shutdown.started()) return
  try {
    await client.login(process.env.BOT_TOKEN)
  } catch (e) {
    // Do not exit at once: a restart every minute would spend Discord's daily login limit (about
    // 1,000) on a setup mistake. The heartbeat shuts the bot down after 5 minutes without a
    // connection, and the restart policy tries again.
    const advice = loginGuidance(e)
    global.logger.error(`Logging in to Discord failed: ${e?.message ?? e}. ${advice} Trying again in 5 minutes.`)
    global.webhook.error(`Logging in to Discord failed: ${e?.message ?? e}. ${advice}`)
  }
}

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
