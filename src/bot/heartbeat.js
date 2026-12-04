const fs = require('fs')

const DEFAULT_FILE = '/tmp/logger-heartbeat'

// True when every shard is connected. client.ws.status cannot be used: discord.js 14 sets it to
// Ready once and never changes it back, while each shard's own status follows the connection.
function isConnected (client) {
  // Loaded here, not at the top, so src/healthcheck.js can read DEFAULT_FILE without loading
  // discord.js on every check.
  const { Status } = require('discord.js')
  // A destroyed client can still be reconnected by the gateway library after a failed login, with no
  // token for REST: that "connection" is useless and must not look healthy.
  if (client.ws.destroyed) return false
  const shards = client.ws.shards
  if (!shards || shards.size === 0) return false
  for (const shard of shards.values()) {
    if (shard.status !== Status.Ready) return false
  }
  return true
}

// While the client is connected to Discord, writes the current time to a file that
// src/healthcheck.js reads. If the client has not been connected for maxDisconnectedMs, calls
// onDead once; the bot then shuts down and exits 1, because Docker does not restart a container for
// being unhealthy, and the restart policy restarts it after the exit.
//
// Returns { tick, stop }. tick() runs one check; tests call it directly with a fake clock.
function startHeartbeat ({
  client,
  logger,
  onDead,
  file = process.env.HEARTBEAT_FILE || DEFAULT_FILE,
  intervalMs = 30 * 1000,
  maxDisconnectedMs = 5 * 60 * 1000,
  now = () => Date.now(),
  writeFile = (path, data) => fs.writeFileSync(path, data),
  autoStart = true
}) {
  // Counting starts now, so the bot has maxDisconnectedMs to log in.
  let lastConnected = now()
  let dead = false

  function tick () {
    if (dead) return
    const t = now()
    if (isConnected(client)) {
      lastConnected = t
      try {
        writeFile(file, String(t))
      } catch (e) {
        logger.error(`Could not write the heartbeat file ${file}:`, e)
      }
    } else if (t - lastConnected > maxDisconnectedMs) {
      dead = true
      logger.error(`Not connected to Discord for ${Math.round((t - lastConnected) / 1000)} s, shutting down so the container restarts.`)
      onDead()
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

module.exports = { startHeartbeat, isConnected, DEFAULT_FILE }
