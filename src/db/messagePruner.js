const { DEFAULT_RETENTION_DAYS } = require('../bot/config')

const DAY_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000

// Batched DELETE using the messages_ts_idx index so each statement stays fast and under
// Postgres's statement_timeout even after a backlog.
const PRUNE_SQL = 'DELETE FROM messages WHERE id IN (SELECT id FROM messages WHERE ts < $1 ORDER BY ts ASC LIMIT $2)'

// Deletes stored messages older than `days` in batches on an hourly timer.
//
// start() schedules the timer and runs an initial pass in the background (call it after
// generateTables() has ensured the table and index exist). stop() clears the timer and stops
// any in-flight prune loop before its next batch.
function createPruner ({
  pool,
  days = DEFAULT_RETENTION_DAYS,
  batchSize = 5000,
  maxBatches = 200,
  intervalMs = HOUR_MS,
  now = () => Date.now(),
  logger = console
}) {
  let timer = null
  let stopped = false
  let running = null

  function pruneOnce () {
    if (stopped) return Promise.resolve(0)
    if (running) return running
    running = (async () => {
      try {
        const cutoff = new Date(now() - days * DAY_MS).toISOString()
        let total = 0
        for (let i = 0; i < maxBatches; i++) {
          if (stopped) break
          const res = await pool.query(PRUNE_SQL, [cutoff, batchSize])
          const deleted = res?.rowCount ?? 0
          total += deleted
          if (deleted < batchSize) break
        }
        if (total > 0) {
          logger.info?.(`Pruned ${total} stored message(s) older than ${days} day(s).`)
        }
        return total
      } finally {
        running = null
      }
    })()
    return running
  }

  function runLogged () {
    pruneOnce().catch(e => logger.error?.('Pruning old stored messages failed:', e))
  }

  function start () {
    if (stopped || timer) return
    timer = setInterval(runLogged, intervalMs)
    timer.unref?.()
    runLogged()
  }

  function stop () {
    stopped = true
    if (timer) {
      clearInterval(timer)
      timer = null
    }
  }

  return { pruneOnce, start, stop, days }
}

module.exports = { createPruner, PRUNE_SQL, DAY_MS, HOUR_MS }
