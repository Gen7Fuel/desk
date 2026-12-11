const { createHash, randomBytes } = require('node:crypto')
const express = require('express')
const jwt = require('jsonwebtoken')
const Role = require('../roles/role.model')
const User = require('../users/user.model')
const SsoAttempt = require('./auth.sso.model')
const { getDeskJwtSecret, issueDeskToken } = require('./desk-session')

const attemptCookie = '__Host-desk-sso-attempt'
const handoffCookie = '__Host-desk-sso-handoff'
const cookieOptions = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' }
const attemptTtl = 10 * 60 * 1000
const handoffTtl = 60 * 1000
const failedLogin = '/login?sso=failed'
const unavailable = { message: 'TheHub sign-in is unavailable.' }

function readHttpsUrl(value, expectedPath, setting) {
  let url
  try { url = new URL(value) } catch { throw new Error(`${setting} must be an HTTPS URL`) }
  if (url.protocol !== 'https:' || url.username || url.password ||
      url.pathname !== expectedPath || value !== url.href) {
    throw new Error(`${setting} must be an HTTPS URL ending in ${expectedPath}`)
  }
  if (url.search || url.hash) {
    throw new Error(`${setting} must omit query parameters and fragments`)
  }
  return url
}

function readSsoIssuer(env = process.env) {
  return readHttpsUrl(env.DESK_SSO_ISSUER, '/login-auth/sso', 'DESK_SSO_ISSUER').href
}

function getSsoConfig(env = process.env) {
  const { DESK_SSO_ISSUER, DESK_SSO_CLIENT_ID, DESK_SSO_CLIENT_SECRET, DESK_SSO_REDIRECT_URI } = env
  if (![DESK_SSO_ISSUER, DESK_SSO_CLIENT_ID, DESK_SSO_CLIENT_SECRET, DESK_SSO_REDIRECT_URI].some(Boolean)) {
    return null
  }
  if (!DESK_SSO_CLIENT_ID?.trim() || !DESK_SSO_CLIENT_SECRET?.trim()) {
    throw new Error('DESK_SSO_CLIENT_ID and DESK_SSO_CLIENT_SECRET must be configured for SSO')
  }
  const issuer = readSsoIssuer(env)
  const redirectUri = readHttpsUrl(DESK_SSO_REDIRECT_URI, '/api/auth/sso/callback', 'DESK_SSO_REDIRECT_URI')
  return {
    issuer,
    clientId: DESK_SSO_CLIENT_ID,
    clientSecret: DESK_SSO_CLIENT_SECRET,
    redirectUri,
    signingSecret: getDeskJwtSecret({ required: true }),
  }
}

// Reasons are fixed strings and library error codes, never tokens, cookies or identities.
function logRejection(step, reason) {
  console.warn(`[auth/sso] ${step} rejected: ${reason}`)
}

function errorCode(error) {
  return [error?.name, error?.code, error?.error].filter(Boolean).join(' ') || 'unknown error'
}

function makeOpenIdClient(settings) {
  let initialization
  return async () => {
    initialization ??= import('openid-client').then(async oidc => ({
      oidc,
      config: await oidc.discovery(
        new URL(settings.issuer),
        settings.clientId,
        { token_endpoint_auth_method: 'client_secret_basic', id_token_signed_response_alg: 'RS256' },
        oidc.ClientSecretBasic(settings.clientSecret),
        { timeout: 8, execute: [oidc.enableNonRepudiationChecks] },
      ),
    })).catch(error => {
      initialization = undefined
      throw error
    })
    return initialization
  }
}

function hashCookie(value) {
  return createHash('sha256').update(value).digest('hex')
}

function readCookie(req, name) {
  const prefix = `${name}=`
  const pair = req.headers.cookie?.split(';').map(entry => entry.trim()).find(entry => entry.startsWith(prefix))
  const value = pair?.slice(prefix.length)
  return /^[A-Za-z0-9_-]{43}$/.test(value || '') ? value : null
}

async function saveAttempt(res, name, ttl, record) {
  const value = randomBytes(32).toString('base64url')
  await SsoAttempt.create({
    _id: hashCookie(value),
    expiresAt: new Date(Date.now() + ttl),
    ...record,
  })
  res.cookie(name, value, { ...cookieOptions, maxAge: ttl })
}

function linkedIdentity(issuer, subject) {
  return { 'ssoIdentity.issuer': issuer, 'ssoIdentity.subject': subject }
}

async function hasDeskRole(user) {
  return Boolean(user?.role && await Role.exists({ name: user.role }))
}

// Access is granted in Desk under Settings -> Users. The first sign-in binds that entry to the
// Hub account with the same email. Later sign-ins match on the Hub account ID alone.
async function findDeskUser(issuer, subject, email) {
  const linked = await User.findOne(linkedIdentity(issuer, subject))
  if (linked) return await hasDeskRole(linked) ? linked : null

  const address = typeof email === 'string' ? email.trim().toLowerCase() : ''
  if (!address) return null
  const unlinked = { email: address, ssoIdentity: { $exists: false } }
  const invited = await User.findOne(unlinked)
  if (!await hasDeskRole(invited)) return null
  return User.findOneAndUpdate(
    unlinked,
    { $set: { ssoIdentity: { issuer, subject } } },
    { returnDocument: 'after' },
  )
}

function readHubTokenExpiry(externalToken, subject) {
  if (typeof externalToken !== 'string' || !externalToken || externalToken.length > 4096) {
    throw new Error('The Hub credential is missing')
  }
  // UserInfo supplies this separate Hub API bearer over its protected backchannel.
  // The Hub API verifies its signature. Desk checks the binding and session limit.
  const claims = jwt.decode(externalToken)
  if (claims?.id !== subject || !Number.isSafeInteger(claims.exp) ||
      claims.exp <= Math.floor(Date.now() / 1000)) {
    throw new Error('The Hub credential is invalid or has expired')
  }
  return claims.exp
}

function createSsoRouter({ settings = getSsoConfig(), getOpenIdClient } = {}) {
  const router = express.Router()
  router.use((_req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' })
    next()
  })
  router.get('/status', (_req, res) => res.json({ enabled: Boolean(settings) }))
  if (!settings) return router

  const openIdClient = getOpenIdClient || makeOpenIdClient(settings)

  router.get('/start', async (_req, res) => {
    try {
      const { oidc, config } = await openIdClient()
      const state = oidc.randomState()
      const nonce = oidc.randomNonce()
      const verifier = oidc.randomPKCECodeVerifier()
      const url = oidc.buildAuthorizationUrl(config, {
        redirect_uri: settings.redirectUri.href,
        response_type: 'code',
        scope: 'openid email hub_api',
        prompt: 'login',
        state,
        nonce,
        code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
        code_challenge_method: 'S256',
      })
      await saveAttempt(res, attemptCookie, attemptTtl, { state, nonce, verifier })
      return res.redirect(303, url.href)
    } catch {
      console.error('[auth/sso] could not start sign-in')
      return res.redirect(303, failedLogin)
    }
  })

  router.get('/callback', async (req, res) => {
    const value = readCookie(req, attemptCookie)
    const url = new URL(settings.redirectUri)
    const queryIndex = req.originalUrl.indexOf('?')
    if (queryIndex !== -1) url.search = req.originalUrl.slice(queryIndex)
    const state = url.searchParams.get('state')
    if (!value || !state || url.searchParams.getAll('state').length !== 1) {
      logRejection('callback', value ? 'state parameter missing or repeated' : 'attempt cookie missing')
      return res.redirect(303, failedLogin)
    }

    try {
      const attempt = await SsoAttempt.findOneAndDelete({
        _id: hashCookie(value),
        expiresAt: { $gt: new Date() },
        state,
      })
      if (!attempt) {
        logRejection('callback', 'attempt expired, already used or from another sign-in')
        return res.redirect(303, failedLogin)
      }
      res.clearCookie(attemptCookie, cookieOptions)

      const { oidc, config } = await openIdClient()
      const tokens = await oidc.authorizationCodeGrant(config, url, {
        expectedState: attempt.state,
        expectedNonce: attempt.nonce,
        pkceCodeVerifier: attempt.verifier,
      })
      const subject = tokens.claims()?.sub
      if (typeof subject !== 'string' || !/^[a-f0-9]{24}$/.test(subject)) {
        logRejection('callback', 'identity token has no usable subject')
        return res.redirect(303, failedLogin)
      }

      const profile = await oidc.fetchUserInfo(config, tokens.access_token, subject)
      const externalToken = profile.hub_access_token
      readHubTokenExpiry(externalToken, subject)

      const user = await findDeskUser(settings.issuer, subject, profile.email)
      if (!user) {
        logRejection('callback', 'no Desk user with a role matches this Hub account')
        return res.redirect(303, failedLogin)
      }

      await saveAttempt(res, handoffCookie, handoffTtl, {
        userId: user._id,
        issuer: settings.issuer,
        subject,
        externalToken,
      })
      return res.redirect(303, '/login?sso=complete')
    } catch (error) {
      console.error('[auth/sso] could not complete the provider callback:', errorCode(error))
      return res.redirect(303, failedLogin)
    }
  })

  router.post('/complete', async (req, res) => {
    const value = readCookie(req, handoffCookie)
    if (!value || req.get('origin') !== settings.redirectUri.origin) {
      logRejection('completion', value ? 'unexpected request origin' : 'handoff cookie missing')
      return res.status(401).json(unavailable)
    }
    res.clearCookie(handoffCookie, cookieOptions)
    try {
      const handoff = await SsoAttempt.findOneAndDelete({
        _id: hashCookie(value),
        expiresAt: { $gt: new Date() },
        userId: { $exists: true },
        issuer: settings.issuer,
      })
      if (!handoff) {
        logRejection('completion', 'handoff expired or already used')
        return res.status(401).json(unavailable)
      }
      const user = await User.findOne({
        _id: handoff.userId,
        ...linkedIdentity(handoff.issuer, handoff.subject),
      })
      if (!await hasDeskRole(user)) {
        logRejection('completion', 'the account link or Desk role no longer applies')
        return res.status(401).json(unavailable)
      }

      const expiresAt = readHubTokenExpiry(handoff.externalToken, handoff.subject)
      const token = await issueDeskToken(user, handoff.externalToken, {
        expiresAt,
        secret: settings.signingSecret,
      })
      return res.json({ token })
    } catch (error) {
      console.error('[auth/sso] could not issue the Desk session:', errorCode(error))
      return res.status(401).json(unavailable)
    }
  })

  return router
}

module.exports = { createSsoRouter, getSsoConfig, readSsoIssuer }
