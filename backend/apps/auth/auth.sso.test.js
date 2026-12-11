const express = require('express')
const jwt = require('jsonwebtoken')
const request = require('supertest')
const User = require('../users/user.model')
const Role = require('../roles/role.model')
const Attempts = require('./auth.sso.model')
const { createSsoRouter } = require('./auth.sso')

const issuer = 'https://hub.example.invalid/login-auth/sso'
const redirectUri = new URL('https://desk.example.invalid/api/auth/sso/callback')
const subject = '65f000000000000000000001'
const signingSecret = 'synthetic-desk-signing-key'
const root = '/api/auth/sso'

function makeFixture({ linked = true, invited = false, role = 'pilot' } = {}) {
  const externalToken = jwt.sign({ id: subject }, 'synthetic-hub-secret', { expiresIn: 300 })
  const localUser = {
    _id: 'desk-user',
    email: 'desk-user@example.invalid',
    role,
    toObject: () => ({ permissionOverrides: { settings: { users: { read: false } } } }),
  }
  const isLinkedQuery = query =>
    query['ssoIdentity.issuer'] === issuer && query['ssoIdentity.subject'] === subject &&
    (!query._id || query._id === localUser._id)
  let bound = linked
  vi.spyOn(User, 'findOne').mockImplementation(async query => {
    if (query.email) return invited && !bound && query.email === localUser.email ? localUser : null
    return bound && isLinkedQuery(query) ? localUser : null
  })
  const link = vi.spyOn(User, 'findOneAndUpdate').mockImplementation(async () => {
    bound = true
    return localUser
  })
  vi.spyOn(Role, 'exists').mockImplementation(async ({ name }) => name === 'pilot')
  vi.spyOn(Role, 'findOne').mockResolvedValue({
    toObject: () => ({ permissions: { settings: { users: { read: true, update: true } } } }),
  })
  const records = new Map()
  vi.spyOn(Attempts, 'create').mockImplementation(async record => records.set(record._id, record))
  vi.spyOn(Attempts, 'findOneAndDelete').mockImplementation(async query => {
    const record = records.get(query._id)
    if (!record || record.expiresAt <= query.expiresAt.$gt ||
        (query.state && query.state !== record.state) ||
        (query.issuer && query.issuer !== record.issuer) ||
        (query.userId?.$exists && !record.userId)) return null
    records.delete(query._id)
    return record
  })
  const oidc = {
    randomState: () => 'test-state',
    randomNonce: () => 'test-nonce',
    randomPKCECodeVerifier: () => 'test-verifier',
    calculatePKCECodeChallenge: async () => 'test-challenge',
    buildAuthorizationUrl: vi.fn(() => new URL(issuer + '/auth')),
    authorizationCodeGrant: vi.fn(async () => ({
      claims: () => ({ sub: subject }), access_token: 'synthetic-oidc-access-token',
    })),
    fetchUserInfo: vi.fn(async () => ({
      sub: subject, email: 'Desk-User@example.invalid', hub_access_token: externalToken,
    })),
  }
  const app = express()
  app.use(root, createSsoRouter({
    settings: { issuer, redirectUri, signingSecret },
    getOpenIdClient: async () => ({ oidc }),
  }))
  return { client: request(app), oidc, externalToken, link }
}

function browserCookie(response, name) {
  const cookie = response.headers['set-cookie'].find(header => header.startsWith(name + '='))
  expect(cookie).toContain('HttpOnly')
  expect(cookie).toContain('Secure')
  expect(cookie).toContain('SameSite=Lax')
  return cookie.split(';')[0]
}

afterEach(() => vi.restoreAllMocks())

it('authorizes a linked user with Desk permissions and a one-time handoff', async () => {
  const { client, oidc, externalToken } = makeFixture()
  const start = await client.get(root + '/start').expect(303)
  expect(oidc.buildAuthorizationUrl).toHaveBeenCalledWith(undefined, expect.objectContaining({
    prompt: 'login', state: 'test-state', nonce: 'test-nonce',
    code_challenge_method: 'S256', code_challenge: 'test-challenge',
    redirect_uri: redirectUri.href, scope: 'openid email hub_api',
  }))
  const attempt = browserCookie(start, '__Host-desk-sso-attempt')
  const callback = await client.get(root + '/callback?state=test-state&code=test-code')
    .set('Cookie', attempt).expect(303)
  expect(callback.headers.location).toBe('/login?sso=complete')
  expect(oidc.authorizationCodeGrant).toHaveBeenCalledWith(
    undefined,
    new URL(redirectUri.href + '?state=test-state&code=test-code'),
    { expectedState: 'test-state', expectedNonce: 'test-nonce', pkceCodeVerifier: 'test-verifier' },
  )
  const handoff = browserCookie(callback, '__Host-desk-sso-handoff')
  await client.post(root + '/complete').set('Cookie', handoff).set('Origin', issuer).expect(401)

  const finish = () => client.post(root + '/complete')
    .set('Cookie', handoff).set('Origin', redirectUri.origin)
  const responses = await Promise.all([finish(), finish()])
  expect(responses.map(response => response.status).sort()).toEqual([200, 401])
  const { token } = responses.find(response => response.status === 200).body
  const claims = jwt.verify(token, signingSecret, { algorithms: ['HS256'] })
  expect(claims).toMatchObject({
    email: 'desk-user@example.invalid',
    userId: 'desk-user',
    externalToken,
    exp: jwt.decode(externalToken).exp,
    permissions: { settings: { users: { read: false, update: true } } },
  })
  await client.get(root + '/callback?state=test-state&code=test-code')
    .set('Cookie', attempt).expect(303).expect('Location', '/login?sso=failed')
  expect(oidc.authorizationCodeGrant).toHaveBeenCalledTimes(1)
})

it('denies bad state and Hub accounts that are not in Desk', async () => {
  const { client, oidc } = makeFixture({ linked: false })
  const start = await client.get(root + '/start').expect(303)
  const attempt = browserCookie(start, '__Host-desk-sso-attempt')
  await client.get(root + '/callback?state=invalid&code=test-code')
    .set('Cookie', attempt).expect(303).expect('Location', '/login?sso=failed')
  expect(oidc.authorizationCodeGrant).not.toHaveBeenCalled()
  const result = await client.get(root + '/callback?state=test-state&code=test-code')
    .set('Cookie', attempt).expect(303).expect('Location', '/login?sso=failed')
  expect(result.headers['set-cookie'].join(';')).not.toContain('__Host-desk-sso-handoff')
})

async function signIn(client) {
  const start = await client.get(root + '/start').expect(303)
  return client.get(root + '/callback?state=test-state&code=test-code')
    .set('Cookie', browserCookie(start, '__Host-desk-sso-attempt')).expect(303)
}

it('links a Desk user to the Hub account with the same email on first sign-in', async () => {
  const { client, link } = makeFixture({ linked: false, invited: true })
  const callback = await signIn(client)
  expect(callback.headers.location).toBe('/login?sso=complete')
  expect(link).toHaveBeenCalledExactlyOnceWith(
    { email: 'desk-user@example.invalid', ssoIdentity: { $exists: false } },
    { $set: { ssoIdentity: { issuer, subject } } },
    { returnDocument: 'after' },
  )
  await client.post(root + '/complete')
    .set('Cookie', browserCookie(callback, '__Host-desk-sso-handoff'))
    .set('Origin', redirectUri.origin).expect(200)
})

it.each([
  ['linked', { role: null }],
  ['linked, with a deleted role', { role: 'removed' }],
  ['not yet linked', { linked: false, invited: true, role: null }],
])('refuses a Desk user without a role (%s)', async (_case, options) => {
  const { client, link } = makeFixture(options)
  const callback = await signIn(client)
  expect(callback.headers.location).toBe('/login?sso=failed')
  expect(link).not.toHaveBeenCalled()
})

it('omits sign-in routes when sign-in is not configured', async () => {
  const app = express()
  app.use(root, createSsoRouter({ settings: null }))
  await request(app).get(root + '/status').expect(200, { enabled: false })
  await request(app).get(root + '/start').expect(404)
})
