const fs = require('fs')

const DEFAULT_FILE = '/tmp/logger-heartbeat'

// While the client is connected to Discord, writes the current time to a file that
// src/healthcheck.js reads. If the client has not been connected for maxDisconnectedMs, the process
// exits with code 1, because Docker does not restart a container for being unhealthy; the restart
// policy restarts it after the exit.
//
// Returns { tick, stop }. tick() runs one check; tests call it directly with a fake clock.
function startHeartbeat ({
  client,
  logger,
  file = process.env.HEARTBEAT_FILE || DEFAULT_FILE,
  intervalMs = 30 * 1000,
  maxDisconnectedMs = 5 * 60 * 1000,
  now = () => Date.now(),
  writeFile = (path, data) => fs.writeFileSync(path, data),
  exit = code => process.exit(code),
  autoStart = true
}) {
  // Loaded here, not at the top, so src/healthcheck.js can read DEFAULT_FILE without loading
  // discord.js on every check.
  const { Status } = require('discord.js')
  // Counting starts now, so the bot has maxDisconnectedMs to log in.
  let lastConnected = now()
  let exited = false

  function tick () {
    if (exited) return
    const t = now()
    if (client.ws.status === Status.Ready) {
      lastConnected = t
      try {
        writeFile(file, String(t))
      } catch (e) {
        logger.error(`Could not write the heartbeat file ${file}:`, e)
      }
    } else if (t - lastConnected > maxDisconnectedMs) {
      exited = true
      logger.error(`Not connected to Discord for ${Math.round((t - lastConnected) / 1000)} s, exiting so the container restarts.`)
      exit(1)
    }
  }

  let timer = null
  if (autoStart) {
    timer = setInterval(tick, intervalMs)
    if (typeof timer.unref === 'function') timer.unref()
  }

  return {
    tick,
    stop () {
      if (timer) clearInterval(timer)
      timer = null
    }
  }
}

module.exports = { startHeartbeat, DEFAULT_FILE }
