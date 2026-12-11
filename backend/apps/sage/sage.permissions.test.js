const express = require('express')
const jwt = require('jsonwebtoken')
const request = require('supertest')
const { buildDefaultPermissions } = require('../../lib/permissions')
const { getDeskJwtSecret } = require('../auth/desk-session')

const app = express()
app.use(express.json())
app.use('/sage', require('./sage.routes'))
app.use('/', require('../projects/projects.routes'))

function bearer(...grants) {
  const permissions = buildDefaultPermissions(false)
  for (const grant of grants) {
    const parts = grant.split('.')
    const action = parts.pop()
    parts.reduce((node, part) => node[part], permissions)[action] = true
  }
  return 'Bearer ' + jwt.sign({ permissions }, getDeskJwtSecret())
}

const call = ([method, path], token) => request(app)[method](path).set('Authorization', token)

const routes = [
  ...  require('./sage.routes').stack.map(l => [Object.keys(l.route.methods)[0], '/sage' + l.route.path]),
  ...  require('../projects/projects.routes').stack.map(l => [Object.keys(l.route.methods)[0], l.route.path]),
]

beforeEach(() => vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline'))))
afterEach(() => vi.unstubAllGlobals())

it('refuses every Sage and Projects route to a signed-in user with no permissions', async () => {
  expect(routes.length).toBe(27)
  for (const [method, path] of routes) {
    const response = await call([method, path.replace(/:\w+/g, 'x')], bearer())
    expect([method, path, response.status]).toEqual([method, path, 403])
  }
  expect(fetch).not.toHaveBeenCalled()
})

it.each([
  ['fuel.fuelInvoicing.read', ['post', '/sage/connect'], ['post', '/sage/bill']],
  ['fuel.fuelInvoicing.create', ['post', '/sage/invoice'], ['post', '/sage/deposit']],
  ['hub.payables.read', ['post', '/sage/bill'], ['post', '/sage/journal-entry']],
  ['hub.intacct.read', ['post', '/sage/journal-entry'], ['get', '/sage/deposit-lines']],
  ['hub.cashManagement.read', ['post', '/sage/deposit'], ['post', '/sage/bill']],
  ['projects.read', ['get', '/projects/x'], ['delete', '/projects/x']],
])('limits %s to the routes its pages call', async (grant, allowed, refused) => {
  expect((await call(allowed, bearer(grant))).status).not.toBe(403)
  expect((await call(refused, bearer(grant))).status).toBe(403)
})
