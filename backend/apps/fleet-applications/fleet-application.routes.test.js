const request = require('supertest')
const express = require('express')
const { authHeader } = require('../../tests/helpers/auth')
const { buildDefaultPermissions } = require('../../lib/permissions')
const FleetApplication = require('./fleet-application.model')

const AUTH = authHeader({ permissions: buildDefaultPermissions(true) })
const NO_PERMS = authHeader({ permissions: buildDefaultPermissions(false) })

function makeApp() {
  const app = express()
  app.use(express.json())
  app.use('/api', require('./fleet-application.routes'))
  return app
}

afterEach(() => vi.restoreAllMocks())

describe('GET /api/fleet-applications', () => {
  it('returns applications, newest first', async () => {
    const sort = vi.fn().mockResolvedValue([{ _id: 'a1' }])
    vi.spyOn(FleetApplication, 'find').mockReturnValue({ sort })
    const res = await request(makeApp()).get('/api/fleet-applications').set('Authorization', AUTH)
    expect(res.status).toBe(200)
    expect(sort).toHaveBeenCalledWith({ receivedAt: -1 })
    expect(FleetApplication.find).toHaveBeenCalledWith({ clearedAt: null })
  })

  it('rejects a user without access', async () => {
    const res = await request(makeApp()).get('/api/fleet-applications').set('Authorization', NO_PERMS)
    expect(res.status).toBe(403)
  })

  it('rejects a request with no token', async () => {
    const res = await request(makeApp()).get('/api/fleet-applications')
    expect(res.status).toBe(401)
  })
})

describe('PATCH /api/fleet-applications/:id (notes only)', () => {
  const ID = '507f1f77bcf86cd799439011'

  it('saves notes', async () => {
    const spy = vi.spyOn(FleetApplication, 'findByIdAndUpdate').mockResolvedValue({ _id: ID })
    const res = await request(makeApp()).patch(`/api/fleet-applications/${ID}`).set('Authorization', AUTH).send({ notes: 'Called them' })
    expect(res.status).toBe(200)
    expect(spy.mock.calls[0][1]).toEqual({ notes: 'Called them' })
  })

  it('cannot be used to change the status or any other field', async () => {
    const spy = vi.spyOn(FleetApplication, 'findByIdAndUpdate').mockResolvedValue({ _id: ID })
    await request(makeApp()).patch(`/api/fleet-applications/${ID}`).set('Authorization', AUTH).send({ notes: 'x', status: 'approved', name: 'Hacker', sageCustomerId: 'C1' })
    expect(spy.mock.calls[0][1]).toEqual({ notes: 'x' })
  })

  it('rejects a request with no notes', async () => {
    const res = await request(makeApp()).patch(`/api/fleet-applications/${ID}`).set('Authorization', AUTH).send({ status: 'approved' })
    expect(res.status).toBe(400)
  })

  it('returns 404 when not found', async () => {
    vi.spyOn(FleetApplication, 'findByIdAndUpdate').mockResolvedValue(null)
    const res = await request(makeApp()).patch(`/api/fleet-applications/${ID}`).set('Authorization', AUTH).send({ notes: 'x' })
    expect(res.status).toBe(404)
  })

  it('rejects a user without update access', async () => {
    const res = await request(makeApp()).patch(`/api/fleet-applications/${ID}`).set('Authorization', NO_PERMS).send({ notes: 'x' })
    expect(res.status).toBe(403)
  })
})

describe('POST /api/fleet-applications/:id/clear', () => {
  const ID = '507f1f77bcf86cd799439011'

  it('marks the application cleared without deleting it or changing anything else', async () => {
    const spy = vi.spyOn(FleetApplication, 'findOneAndUpdate').mockResolvedValue({ _id: ID })
    const res = await request(makeApp()).post(`/api/fleet-applications/${ID}/clear`).set('Authorization', AUTH).send({ status: 'approved' })
    expect(res.status).toBe(200)
    expect(spy.mock.calls[0][0]).toEqual({ _id: ID, clearedAt: null })
    expect(Object.keys(spy.mock.calls[0][1])).toEqual(['clearedAt', 'clearedBy'])
  })

  it('returns 404 when it is missing or already cleared', async () => {
    vi.spyOn(FleetApplication, 'findOneAndUpdate').mockResolvedValue(null)
    const res = await request(makeApp()).post(`/api/fleet-applications/${ID}/clear`).set('Authorization', AUTH)
    expect(res.status).toBe(404)
  })

  it('rejects a user without update access', async () => {
    const spy = vi.spyOn(FleetApplication, 'findOneAndUpdate')
    const res = await request(makeApp()).post(`/api/fleet-applications/${ID}/clear`).set('Authorization', NO_PERMS)
    expect(res.status).toBe(403)
    expect(spy).not.toHaveBeenCalled()
  })
})

describe('POST /api/fleet-applications/:id/decision', () => {
  const ID = '507f1f77bcf86cd799439011'

  it('turns a decision problem into a clear response', async () => {
    // no email wording exists yet, so the real decision flow refuses before touching anything
    const res = await request(makeApp()).post(`/api/fleet-applications/${ID}/decision`).set('Authorization', AUTH).send({ decision: 'approve' })
    expect(res.status).toBe(503)
    expect(res.body.error).toMatch(/not been set up/)
  })

  it('rejects an unknown decision', async () => {
    const res = await request(makeApp()).post(`/api/fleet-applications/${ID}/decision`).set('Authorization', AUTH).send({ decision: 'reopen' })
    expect(res.status).toBe(400)
  })

  it('rejects a user without update access', async () => {
    const res = await request(makeApp()).post(`/api/fleet-applications/${ID}/decision`).set('Authorization', NO_PERMS).send({ decision: 'approve' })
    expect(res.status).toBe(403)
  })

  it('rejects a request with no token', async () => {
    const res = await request(makeApp()).post(`/api/fleet-applications/${ID}/decision`).send({ decision: 'approve' })
    expect(res.status).toBe(401)
  })
})

describe('GET /api/fleet-applications/mailbox-status', () => {
  it('returns the current mailbox check status', async () => {
    const res = await request(makeApp()).get('/api/fleet-applications/mailbox-status').set('Authorization', AUTH)
    expect(res.status).toBe(200)
    expect(res.body).toHaveProperty('configured')
    expect(res.body).toHaveProperty('lastCheckedAt')
  })

  it('rejects a user without access', async () => {
    const res = await request(makeApp()).get('/api/fleet-applications/mailbox-status').set('Authorization', NO_PERMS)
    expect(res.status).toBe(403)
  })
})
