const { migrateCollection } = require('./migrate-fleet-permissions')

describe('Fleet permission backfill', () => {
  it('previews changes and updates the permission field only once', async () => {
    const before = { hub: { read: true, fleetCards: { read: true } } }
    const after = { hub: { read: true }, fleet: { fleetCards: { read: true } } }
    const records = [{ _id: 'role', permissions: before }, { _id: 'other' }]
    const collection = {
      async *find() { yield* records },
      updateOne: vi.fn(async (_filter, update) => {
        Object.assign(records[0], update.$set)
        return { modifiedCount: 1, matchedCount: 1 }
      }),
    }

    await expect(migrateCollection(collection, 'permissions', false)).resolves.toEqual({
      scanned: 2, pending: 1, updated: 0, conflicts: 0,
    })
    expect(collection.updateOne).not.toHaveBeenCalled()

    await expect(migrateCollection(collection, 'permissions', true)).resolves.toEqual({
      scanned: 2, pending: 1, updated: 1, conflicts: 0,
    })
    expect(collection.updateOne).toHaveBeenCalledWith(
      { _id: 'role', permissions: { $eq: before } },
      { $set: { permissions: after } },
    )

    expect((await migrateCollection(collection, 'permissions', true)).pending).toBe(0)
    expect(collection.updateOne).toHaveBeenCalledTimes(1)
  })

  it('reports conflicts and preserves an explicit denial for both report permissions', async () => {
    const before = { hub: { fleetCardCompliance: { read: false } } }
    const collection = {
      async *find() { yield { _id: 'user', permissionOverrides: before } },
      updateOne: vi.fn().mockResolvedValue({ modifiedCount: 0, matchedCount: 0 }),
    }

    await expect(migrateCollection(collection, 'permissionOverrides', true)).resolves.toEqual({
      scanned: 1, pending: 1, updated: 0, conflicts: 1,
    })
    expect(collection.updateOne).toHaveBeenCalledWith(
      { _id: 'user', permissionOverrides: { $eq: before } },
      { $set: { permissionOverrides: {
        hub: {},
        fleet: { fleetCardCompliance: { read: false }, poCardCheckLog: { read: false } },
      } } },
    )
  })
})
