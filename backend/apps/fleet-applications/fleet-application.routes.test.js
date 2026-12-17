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

describe('PATCH /api/fleet-applications/:id', () => {
  const ID = '507f1f77bcf86cd799439011'

  it('approves and records who and when', async () => {
    const spy = vi.spyOn(FleetApplication, 'findByIdAndUpdate').mockResolvedValue({ _id: ID, status: 'approved' })
    const res = await request(makeApp()).patch(`/api/fleet-applications/${ID}`).set('Authorization', AUTH).send({ status: 'approved' })
    expect(res.status).toBe(200)
    const update = spy.mock.calls[0][1]
    expect(update.status).toBe('approved')
    expect(update.reviewedBy).toBe('test@gen7fuel.com')
    expect(update.reviewedAt).toBeInstanceOf(Date)
  })

  it('clears the reviewer when moved back to new', async () => {
    const spy = vi.spyOn(FleetApplication, 'findByIdAndUpdate').mockResolvedValue({ _id: ID })
    await request(makeApp()).patch(`/api/fleet-applications/${ID}`).set('Authorization', AUTH).send({ status: 'new' })
    expect(spy.mock.calls[0][1]).toMatchObject({ status: 'new', reviewedBy: '', reviewedAt: null })
  })

  it('saves notes without changing the status', async () => {
    const spy = vi.spyOn(FleetApplication, 'findByIdAndUpdate').mockResolvedValue({ _id: ID })
    await request(makeApp()).patch(`/api/fleet-applications/${ID}`).set('Authorization', AUTH).send({ notes: 'Called them' })
    expect(spy.mock.calls[0][1]).toEqual({ notes: 'Called them' })
  })

  it('rejects an unknown status', async () => {
    const res = await request(makeApp()).patch(`/api/fleet-applications/${ID}`).set('Authorization', AUTH).send({ status: 'maybe' })
    expect(res.status).toBe(400)
  })

  it('rejects an empty update', async () => {
    const res = await request(makeApp()).patch(`/api/fleet-applications/${ID}`).set('Authorization', AUTH).send({})
    expect(res.status).toBe(400)
  })

  it('does not let the request change the email fields', async () => {
    const spy = vi.spyOn(FleetApplication, 'findByIdAndUpdate').mockResolvedValue({ _id: ID })
    await request(makeApp()).patch(`/api/fleet-applications/${ID}`).set('Authorization', AUTH).send({ notes: 'x', name: 'Hacker', messageId: 'z' })
    expect(spy.mock.calls[0][1]).toEqual({ notes: 'x' })
  })

  it('returns 404 when not found', async () => {
    vi.spyOn(FleetApplication, 'findByIdAndUpdate').mockResolvedValue(null)
    const res = await request(makeApp()).patch(`/api/fleet-applications/${ID}`).set('Authorization', AUTH).send({ status: 'rejected' })
    expect(res.status).toBe(404)
  })

  it('rejects a user without update access', async () => {
    const res = await request(makeApp()).patch(`/api/fleet-applications/${ID}`).set('Authorization', NO_PERMS).send({ status: 'approved' })
    expect(res.status).toBe(403)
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
