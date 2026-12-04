const { loginGuidance } = require('./discordErrors')

// The last part of startup: prepare (tables, settings cache, listeners), then log in. Kept apart from
// index.js so a test can run it with fakes.
//
// prepare:  async steps run in order before logging in.
// shutdown: the bot's shutdown; once one has begun (logger.fatal in a step), the remaining steps are
//           skipped and the bot does not log in.
async function startBot ({ client, token, prepare = [], shutdown, logger, webhook }) {
  for (const step of prepare) {
    if (shutdown.started()) return
    await step()
  }

  if (shutdown.started()) return
  try {
    await client.login(token)
  } catch (e) {
    // Do not exit at once: a restart every minute would spend Discord's daily login limit (about
    // 1,000) on a setup mistake. The heartbeat shuts the bot down after 5 minutes without a
    // connection; a restart policy (the Docker setup has one) then starts it again.
    const reason = String(e?.message ?? e).replace(/\.+$/, '')
    const message = `Logging in to Discord failed: ${reason}. ${loginGuidance(e)}`
    logger.error(`${message} The bot stops within 5 minutes.`)
    webhook?.error(message)
  }
}

module.exports = { startBot }
