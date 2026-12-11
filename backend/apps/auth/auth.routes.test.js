const request = require('supertest')
const express = require('express')

function makeApp() {
  const app = express()
  app.use(express.json())
  app.use('/api', require('./auth.routes'))
  return app
}

it.each(['/api/auth/login', '/api/seed'])('has no %s route', async path => {
  const response = await request(makeApp()).post(path).send({ email: 'staff@example.invalid', password: 'x' })
  expect(response.status).toBe(404)
})
