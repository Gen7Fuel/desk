const jwt = require('jsonwebtoken')
const Role = require('../roles/role.model')
const { buildDefaultPermissions, resolvePermissions } = require('../../lib/permissions')

const developmentSecret = 'desk-dev-secret'

function getDeskJwtSecret({ required = process.env.NODE_ENV === 'production' } = {}) {
  const secret = process.env.JWT_SECRET
  if (secret?.trim() && secret !== developmentSecret) return secret
  if (required) throw new Error('JWT_SECRET must be configured')
  return developmentSecret
}

async function issueDeskToken(user, externalToken, {
  email = user.email,
  expiresAt,
  secret = getDeskJwtSecret(),
} = {}) {
  let permissions = buildDefaultPermissions(false)
  if (user.role) {
    const role = await Role.findOne({ name: user.role })
    if (role) {
      permissions = resolvePermissions(
        permissions,
        resolvePermissions(role.toObject().permissions, user.toObject().permissionOverrides || {}),
      )
    }
  }

  const payload = {
    externalToken,
    email,
    permissions,
    userId: user._id,
    role: user.role,
  }
  const options = { algorithm: 'HS256' }
  if (expiresAt === undefined) {
    options.expiresIn = '8h'
  } else {
    const now = Math.floor(Date.now() / 1000)
    if (expiresAt <= now) throw new Error('The Hub credential has expired')
    payload.exp = Math.min(expiresAt, now + 8 * 60 * 60)
  }
  return jwt.sign(payload, secret, options)
}

module.exports = { getDeskJwtSecret, issueDeskToken }
