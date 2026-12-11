const express = require('express')
const { createSsoRouter } = require('./auth.sso')

// Desk has no password sign-in of its own. Every session starts at TheHub.
const router = express.Router()

router.use('/auth/sso', createSsoRouter())

module.exports = router
