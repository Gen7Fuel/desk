const { isDeepStrictEqual } = require('node:util')
const mongoose = require('mongoose')
const Role = require('../apps/roles/role.model')
const User = require('../apps/users/user.model')
const { normalizeFleetPermissions } = require('../lib/permissions')

class MigrationError extends Error {}

async function migrateCollection(collection, field, apply) {
  const counts = { scanned: 0, pending: 0, updated: 0, conflicts: 0 }
  const cursor = collection.find({}, { projection: { [field]: 1 } })
  for await (const record of cursor) {
    counts.scanned++
    const before = record[field]
    if (!before) continue
    const after = normalizeFleetPermissions(before)
    if (isDeepStrictEqual(before, after)) continue
    counts.pending++
    if (!apply) continue

    const result = await collection.updateOne(
      { _id: record._id, [field]: { $eq: before } },
      { $set: { [field]: after } },
    )
    counts.updated += result.modifiedCount
    counts.conflicts += result.matchedCount === 0 ? 1 : 0
  }
  return counts
}

async function main(args) {
  if (args.length > 1 || (args.length === 1 && args[0] !== '--apply')) {
    throw new MigrationError('Usage: node scripts/migrate-fleet-permissions.js [--apply]')
  }
  if (!process.env.MONGO_URI) throw new MigrationError('MONGO_URI is required')
  const apply = args[0] === '--apply'
  try {
    await mongoose.connect(process.env.MONGO_URI, {
      autoCreate: false,
      autoIndex: false,
    })
    const roles = await migrateCollection(Role.collection, 'permissions', apply)
    const users = await migrateCollection(User.collection, 'permissionOverrides', apply)
    console.log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', roles, users }, null, 2))
    if (roles.conflicts || users.conflicts) {
      throw new MigrationError('Some permissions changed during migration. Rerun to process remaining records.')
    }
  } finally {
    await mongoose.disconnect()
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    // Database errors can include connection details. Only emit messages we control.
    if (error instanceof MigrationError) {
      console.error(error.message)
    } else {
      console.error('Fleet permission migration failed. Check database connectivity and permissions, then rerun.')
    }
    process.exitCode = 1
  })
}

module.exports = { migrateCollection }
