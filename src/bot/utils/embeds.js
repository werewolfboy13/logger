const { formatUser, avatarOf } = require('./formatUser')

module.exports = {
  getEmbedFooter (user) {
    return { text: formatUser(user), icon_url: avatarOf(user, 64) }
  },
  getAuthorField (user) {
    return { name: formatUser(user), icon_url: avatarOf(user) }
  }
}
