const { Pool } = require('pg') // PREREQUISITE: Have postgres installed and your user can connect

require('dotenv').config()
const poolOptions = {
  user: process.env.PGUSER,
  host: process.env.PGHOST,
  database: process.env.PGDATABASE,
  password: process.env.PGPASSWORD,
  port: process.env.PGPORT || 5432,
  max: 5, // 5 clients each, god help us all if this isn't sufficient
  // A database that stops answering must not hold up events (and shutdown) indefinitely.
  connectionTimeoutMillis: 10 * 1000,
  // The server stops a statement after 25 s; the client stops waiting after 30 s. query_timeout alone
  // would leave the statement running (and able to commit later) on a connection back in the pool.
  statement_timeout: 25 * 1000,
  query_timeout: 30 * 1000
}
const pool = new Pool(poolOptions)

pool.on('error', (e) => {
  console.error('Postgres error', e)
})

module.exports = {
  query: async (sqlString, formatArgs) => {
    // SQL injection is taken care of by node-postgres. I'm certain that
    // making my own would be pretty bad compared to a professionally vetted one.
    let transactionClient
    try {
      transactionClient = await pool.connect()
      const returnVals = await transactionClient.query(sqlString, formatArgs)
      transactionClient.release()
      return returnVals
    } catch (e) {
      // Discard the connection after an error (a timeout included) instead of reusing it while busy.
      if (transactionClient) transactionClient.release(e)
      throw new Error(e)
    }
  },
  getPostgresClient: async () => {
    // all calls of this must function .release() on the return value
    try {
      const transactionClient = await pool.connect()
      return transactionClient
    } catch (e) {
      throw new Error(e)
    }
  },
  end: cb => {
    pool.end(cb)
  },
  poolOptions
}
