const express = require('express')
const jwt = require('jsonwebtoken')
const User = require('../users/user.model')
const { issueDeskToken } = require('./desk-session')
const { createSsoRouter } = require('./auth.sso')

const router = express.Router()
const hubOrigin = 'https://app.gen7fuel.com'

router.use('/auth/sso', createSsoRouter())

router.post('/auth/login', async (req, res) => {
  const { email, password } = req.body ?? {}
  if (typeof email !== 'string' || !email.trim() || typeof password !== 'string' || !password) {
    return res.status(400).json({ message: 'Email and password are required.' })
  }
  try {
    const response = await fetch(`${hubOrigin}/login-auth/login?tokenFormat=compact`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    })

    const text = await response.text()
    let data
    try { data = JSON.parse(text) } catch { data = { message: text } }

    if (!response.ok) {
      return res.status(response.status).json(data ?? { message: 'Login failed.' })
    }
    if (typeof data?.token !== 'string' || !data.token) {
      return res.status(502).json({ message: 'Authentication server returned an invalid response.' })
    }

    const normalizedEmail = email.trim().toLowerCase()
    const user = await User.findOneAndUpdate(
      { email: normalizedEmail },
      { $setOnInsert: { email: normalizedEmail, role: null, permissionOverrides: {} } },
      { upsert: true, returnDocument: 'after' },
    )
    if (user.ssoIdentity) {
      // A linked account must resolve to the same Hub user on both login paths.
      const subject = jwt.decode(data.token)?.id
      if (user.ssoIdentity.issuer !== `${hubOrigin}/login-auth/sso` ||
          typeof subject !== 'string' || subject !== user.ssoIdentity.subject) {
        return res.status(403).json({ message: 'This TheHub account is not linked to the Desk user.' })
      }
    }
    const token = await issueDeskToken(user, data.token, { email })
    return res.set('Cache-Control', 'no-store').json({ token })
  } catch {
    console.error('[auth/login] could not finish sign-in')
    return res.status(502).json({ message: 'Could not reach authentication server.' })
  }
})

module.exports = router
