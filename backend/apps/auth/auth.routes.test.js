const request = require('supertest')
const express = require('express')
const jwt = require('jsonwebtoken')
const User = require('../users/user.model')
const Role = require('../roles/role.model')

function makeApp() {
  const app = express()
  app.use(express.json())
  app.use('/api', require('./auth.routes'))
  return app
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

// ── POST /auth/login ───────────────────────────────────────────────────────

describe('POST /api/auth/login', () => {
  it('returns 401 when external auth fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
        text: () => Promise.resolve(JSON.stringify({ message: 'Invalid credentials' })),
      })
    )

    const res = await request(makeApp()).post('/api/auth/login').send({ email: 'x@x.com', password: 'bad' })

    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      'https://app.gen7fuel.com/login-auth/login?tokenFormat=compact',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'x@x.com', password: 'bad' }),
        redirect: 'error',
        signal: expect.any(AbortSignal),
      },
    )
    expect(res.status).toBe(401)
  })

  it('returns 200 with a JWT when external auth succeeds (no role)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({ token: 'ext-token-123' })),
      })
    )

    vi.spyOn(User, 'findOneAndUpdate').mockResolvedValue({
      _id: 'uid1',
      email: 'test@gen7fuel.com',
      role: null,
      permissionOverrides: {},
      toObject() { return { _id: 'uid1', email: 'test@gen7fuel.com', role: null, permissionOverrides: {} } },
    })

    const res = await request(makeApp()).post('/api/auth/login').send({ email: 'test@gen7fuel.com', password: 'pw' })

    expect(res.status).toBe(200)
    expect(res.body).toHaveProperty('token')
  })

  it('embeds the Hub token from the response and logs neither it nor the password', async () => {
    const hubToken = 'compact.hub.token'
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, status: 200, text: () => Promise.resolve(JSON.stringify({ token: hubToken })) }),
    )
    vi.spyOn(User, 'findOneAndUpdate').mockResolvedValue({
      _id: 'uid1', email: 'test@gen7fuel.com', role: null, permissionOverrides: {},
    })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    const res = await request(makeApp()).post('/api/auth/login').send({ email: 'test@gen7fuel.com', password: 'secret-pw' })

    const payload = JSON.parse(Buffer.from(res.body.token.split('.')[1], 'base64url').toString())
    expect(payload.externalToken).toBe(hubToken)
    const logged = log.mock.calls.flat().join(' ')
    expect(logged).not.toContain(hubToken)
    expect(logged).not.toContain('secret-pw')
  })

  it('passes a refused Hub account through as 403 without issuing a token', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 403, text: () => Promise.resolve(JSON.stringify({ message: 'Access Denied. Contact Admin.' })) }),
    )
    const createUser = vi.spyOn(User, 'findOneAndUpdate')

    const res = await request(makeApp()).post('/api/auth/login').send({ email: 'blocked@gen7fuel.com', password: 'pw' })

    expect(res.status).toBe(403)
    expect(res.body).not.toHaveProperty('token')
    expect(createUser).not.toHaveBeenCalled()
  })

  it('returns 200 with resolved permissions when user has a role', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({ token: 'ext-token-abc' })),
      })
    )

    vi.spyOn(User, 'findOneAndUpdate').mockResolvedValue({
      _id: 'uid1',
      email: 'admin@gen7fuel.com',
      role: 'Admin',
      permissionOverrides: {},
      toObject() {
        return { _id: 'uid1', email: 'admin@gen7fuel.com', role: 'Admin', permissionOverrides: {} }
      },
    })

    const { buildDefaultPermissions } = require('../../lib/permissions')
    const adminPerms = buildDefaultPermissions(true)

    vi.spyOn(Role, 'findOne').mockResolvedValue({
      toObject() { return { name: 'Admin', permissions: adminPerms } },
    })

    const res = await request(makeApp()).post('/api/auth/login').send({ email: 'admin@gen7fuel.com', password: 'pw' })

    expect(res.status).toBe(200)
    expect(res.body).toHaveProperty('token')
  })

  it.each([
    ['65f000000000000000000001', 200],
    ['65f000000000000000000002', 403],
  ])('requires the Hub subject to match a linked Desk user (%s)', async (id, status) => {
    const externalToken = jwt.sign({ id }, 'synthetic-hub-secret')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ token: externalToken }),
    }))
    vi.spyOn(User, 'findOneAndUpdate').mockResolvedValue({
      _id: 'desk-user',
      email: 'linked@example.invalid',
      role: null,
      ssoIdentity: {
        issuer: 'https://app.gen7fuel.com/login-auth/sso',
        subject: '65f000000000000000000001',
      },
    })
    const result = await request(makeApp()).post('/api/auth/login').send({
      email: 'linked@example.invalid', password: 'synthetic-password',
    })
    expect(result.status).toBe(status)
    expect(Boolean(result.body.token)).toBe(status === 200)
  })
})

it('does not expose the administrator bootstrap over HTTP', async () => {
  const response = await request(makeApp()).post('/api/seed').send({ email: 'staff@example.invalid' })
  expect(response.status).toBe(404)
})
