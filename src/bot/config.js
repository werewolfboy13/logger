// The environment variables the bot cannot start without. Optional ones have defaults where they are
// read.
const REQUIRED_ENV = [
  'BOT_TOKEN',
  'AES_KEY',
  'PGUSER',
  'PGPASSWORD',
  'PGHOST',
  'PGDATABASE'
]

// Returns the names of the required variables that are unset or empty.
function missingEnv (env) {
  return REQUIRED_ENV.filter(name => !env[name] || !String(env[name]).trim())
}

module.exports = { REQUIRED_ENV, missingEnv }
