const mongoose = require('mongoose')
const { connectToMongo } = require('../../config/db')
const { buildDefaultPermissions } = require('../../lib/permissions')
const Role = require('../roles/role.model')
const User = require('../users/user.model')
const { readSsoIssuer } = require('./auth.sso')

const usage = [
  'Usage:',
  '  node apps/auth/manage-auth.js bootstrap-admin <desk-email>',
  '  node apps/auth/manage-auth.js link <desk-email> <hub-user-id>',
  '  node apps/auth/manage-auth.js unlink <desk-email> <hub-user-id>',
].join('\n')

async function bootstrapAdmin(email) {
  await Role.updateOne(
    { name: 'admin' },
    { $setOnInsert: { name: 'admin', description: 'Full access', permissions: buildDefaultPermissions(true) } },
    { upsert: true },
  )
  await User.updateOne(
    { email },
    { $set: { role: 'admin' }, $setOnInsert: { email, permissionOverrides: {} } },
    { upsert: true },
  )
  console.log('Assigned the admin role.')
}

async function updateLink(command, email, identity) {
  const matchesIdentity = {
    'ssoIdentity.issuer': identity.issuer,
    'ssoIdentity.subject': identity.subject,
  }
  if (command === 'link') {
    const result = await User.updateOne(
      { email, $or: [{ ssoIdentity: { $exists: false } }, matchesIdentity] },
      { $set: { ssoIdentity: identity } },
      { runValidators: true },
    )
    if (!result.matchedCount) {
      throw new OperatorError('The Desk account is missing or already linked to a different Hub identity.')
    }
    console.log('Linked the existing Desk account.')
  } else {
    const result = await User.updateOne({ email, ...matchesIdentity }, { $unset: { ssoIdentity: 1 } })
    if (!result.matchedCount) throw new OperatorError('The requested identity link was not found.')
    console.log('Removed the Desk account link.')
  }
}

class OperatorError extends Error {}

async function run(args) {
  const [command, rawEmail, subject] = args
  const email = rawEmail?.trim().toLowerCase()
  const validEmail = email?.length <= 254 && /^[^@\s]+@[^@\s]+$/.test(email)
  const bootstrap = command === 'bootstrap-admin' && args.length === 2
  const linkOperation = (command === 'link' || command === 'unlink') && args.length === 3 &&
    /^[a-f0-9]{24}$/.test(subject)
  if (!validEmail || (!bootstrap && !linkOperation)) throw new OperatorError(usage)

  let identity
  if (linkOperation) {
    try { identity = { issuer: readSsoIssuer(), subject } } catch (error) {
      throw new OperatorError(error.message)
    }
  }

  await connectToMongo()
  await User.init()
  if (bootstrap) {
    await Role.init()
    await bootstrapAdmin(email)
  } else {
    await updateLink(command, email, identity)
  }
}

run(process.argv.slice(2)).catch(error => {
  if (error instanceof OperatorError) console.error(error.message)
  else if (error.code === 11000) console.error('That identity is already linked to a different Desk account.')
  else console.error('Could not update Desk authentication records.')
  process.exitCode = 1
}).finally(() => mongoose.disconnect())
