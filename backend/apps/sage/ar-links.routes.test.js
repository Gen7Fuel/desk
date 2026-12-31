const express = require('express')
const request = require('supertest')
const { authHeader } = require('../../tests/helpers/auth')
const { createRouter } = require('./ar-links.routes')

const as = (grants) => authHeader({ permissions: { hub: { intacct: grants } } })
const reader = as({ read: true })
const writer = as({ read: true, update: true })
const ID = 'a'.repeat(24)

let model, app
beforeEach(() => {
  model = {
    find: vi.fn(() => ({ sort: () => ({ lean: async () => [{ name: 'Example', sageCustomerId: 'C1' }] }) })),
    bulkWrite: vi.fn().mockResolvedValue({}),
    deleteOne: vi.fn().mockResolvedValue({}),
  }
  app = express().use(express.json()).use('/links', createRouter(model))
})
const put = (links, token = writer) => request(app).put('/links').set('Authorization', token).send({ links })

it('lets Intacct readers list links but not change them', async () => {
  const list = await request(app).get('/links').set('Authorization', reader)
  expect(list.body.links).toHaveLength(1)
  expect((await put([{ name: 'A', sageCustomerId: 'C1' }], reader)).status).toBe(403)
  expect((await request(app).delete(`/links/${ID}`).set('Authorization', reader)).status).toBe(403)
  expect((await request(app).get('/links')).status).toBe(401)
  expect(model.bulkWrite).not.toHaveBeenCalled()
  expect(model.deleteOne).not.toHaveBeenCalled()
})

it('saves one link per name, ignoring case, spacing and HTML escaping', async () => {
  const response = await put([{ name: '  Glass  &amp; Co ', sageCustomerId: 'C00165', csoCustomerId: '50657' }])
  expect(response.body).toEqual({ saved: 1 })
  const [[operation]] = model.bulkWrite.mock.calls[0]
  expect(operation.updateOne.filter).toEqual({ key: 'glass & co' })
  expect(operation.updateOne.update.$set).toMatchObject({ sageCustomerId: 'C00165', csoCustomerId: '50657' })
  expect(operation.updateOne.upsert).toBe(true)
})

it.each([
  [undefined],
  [[]],
  [[{ name: '', sageCustomerId: 'C1' }]],
  [[{ name: 'A', sageCustomerId: '' }]],
  [[{ name: 'A', sageCustomerId: { $ne: null } }]],
])('rejects %j', async (links) => {
  expect((await put(links)).status).toBe(400)
  expect(model.bulkWrite).not.toHaveBeenCalled()
})

it('removes a link by id only', async () => {
  expect((await request(app).delete('/links/not-an-id').set('Authorization', writer)).status).toBe(400)
  expect((await request(app).delete(`/links/${ID}`).set('Authorization', writer)).status).toBe(200)
  expect(model.deleteOne).toHaveBeenCalledWith({ _id: ID })
})
