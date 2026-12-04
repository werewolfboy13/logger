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
  const { createShutdown } = require('./shutdown')
  const { startHeartbeat } = require('./heartbeat')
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

  const heartbeat = startHeartbeat({ client, logger: global.logger })

  const shutdown = createShutdown({
    logger: global.logger,
    // Docker waits stop_grace_period (set longer than this in compose) before killing the process.
    timeoutMs: 8000,
    steps: [
      { name: 'stop heartbeat', run: async () => heartbeat.stop() },
      { name: 'save buffered messages', run: () => batcher.flush() },
      { name: 'disconnect from Discord', run: () => client.destroy() },
      { name: 'close Postgres', run: () => new Promise(resolve => pgPool.end(resolve)) },
      { name: 'close Redis', run: () => global.redis.quit() }
    ]
  })
  process.once('SIGTERM', () => shutdown('SIGTERM'))
  process.once('SIGINT', () => shutdown('SIGINT'))

  await generateTables()
  await cacheGuildInfo()
  addBotListeners(client, global.logger)

  await client.login(process.env.BOT_TOKEN)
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
  process.exit(1)
})
