const express = require('express')
const router = express.Router()
const FleetApplication = require('./fleet-application.model')
const { authenticate, requirePermission } = require('../../middleware/auth')

const { getStatus } = require('./fleet-application.mailbox')
const { decide } = require('./fleet-application.decision')
const { sendApprovalEmailAfterCheck } = require('./fleet-application.manual-email')
const { listGvmAccounts, listStations, checkGvmCards } = require('./fleet-application.gvm')
const { fullCardNumber, sortCards } = require('./fleet-application.approval')
const { refreshAll } = require('./fleet-application.pricebook')

const PERM = 'fleet.fleetApplications'

router.get('/fleet-applications', authenticate, requirePermission(PERM, 'read'), async (req, res) => {
  const applications = await FleetApplication.find({ clearedAt: null }).sort({ receivedAt: -1 })
  res.json(await refreshAll(applications))
})

router.get('/fleet-applications/mailbox-status', authenticate, requirePermission(PERM, 'read'), (req, res) => {
  res.json(getStatus())
})

// The accounts in GVM, for the approval window.
router.get('/fleet-applications/gvm-accounts', authenticate, requirePermission(PERM, 'update'), async (req, res) => {
  try {
    res.json({ accounts: await listGvmAccounts() })
  } catch (err) {
    console.error('[fleet-applications] could not list GVM accounts:', err.message)
    res.status(502).json({ error: err.message })
  }
})

// Where the typed card endings are in GVM, so the window can refuse a card that belongs to someone else.
router.post('/fleet-applications/gvm-cards/check', authenticate, requirePermission(PERM, 'update'), async (req, res) => {
  const endings = Array.isArray(req.body?.endings) ? req.body.endings : []
  const numbers = endings.map(fullCardNumber)
  if (!numbers.length || numbers.length > 50 || numbers.includes(null) || new Set(numbers).size !== numbers.length) {
    return res.status(400).json({ error: 'Send the last 4 to 8 digits of each different card.' })
  }
  try {
    const found = await checkGvmCards(numbers)
    const cards = sortCards(found, String(req.body?.gvmAccount || ''), Boolean(req.body?.newGvmAccount))
    res.json({ cards: cards.map((card, index) => ({ ending: String(endings[index]).trim(), ...card })) })
  } catch (err) {
    console.error('[fleet-applications] could not check cards:', err.message)
    res.status(502).json({ error: err.message })
  }
})

// The stations, with their CStoreOffice codes, for the approval window.
router.get('/fleet-applications/stations', authenticate, requirePermission(PERM, 'update'), async (req, res) => {
  try {
    res.json({ stations: await listStations() })
  } catch (err) {
    console.error('[fleet-applications] could not list stations:', err.message)
    res.status(502).json({ error: err.message })
  }
})

// Notes are the only thing edited directly. Status changes go through /decision,
// so nothing can be approved, extended or declined without its email.
router.patch('/fleet-applications/:id', authenticate, requirePermission(PERM, 'update'), async (req, res) => {
  const { notes } = req.body || {}
  if (typeof notes !== 'string') return res.status(400).json({ error: 'Invalid notes' })
  const application = await FleetApplication.findByIdAndUpdate(req.params.id, { notes }, { new: true })
  if (!application) return res.status(404).json({ error: 'Not found' })
  res.json(application)
})

// Takes a line off the list. No email is sent and nothing changes in Sage or CStoreOffice.
router.post('/fleet-applications/:id/clear', authenticate, requirePermission(PERM, 'update'), async (req, res) => {
  const application = await FleetApplication.findOneAndUpdate(
    { _id: req.params.id, clearedAt: null },
    { clearedAt: new Date(), clearedBy: req.user?.email || '' },
    { new: true },
  )
  if (!application) return res.status(404).json({ error: 'This application was not found. It may already be cleared.' })
  res.json(application)
})

router.post('/fleet-applications/:id/decision', authenticate, requirePermission(PERM, 'update'), async (req, res) => {
  const { decision, linkExisting, address, province, approval } = req.body || {}
  try {
    const application = await decide({
      id: req.params.id,
      decision,
      linkExisting: linkExisting === true,
      address: typeof address === 'string' ? address : '',
      province: typeof province === 'string' ? province : '',
      approval,
      reviewer: req.user?.email || '',
    }, { background: true })
    res.json(application)
  } catch (err) {
    if (!err.status) {
      console.error('[fleet-applications] decision failed:', err)
      return res.status(500).json({ error: 'The decision could not be completed.' })
    }
    const { status, message, code, existing, sageCustomerId } = err
    if (status >= 500) console.error('[fleet-applications] decision problem:', message)
    res.status(status).json({ error: message, ...(code && { code }), ...(existing && { existing }), ...(sageCustomerId && { sageCustomerId }) })
  }
})

// Checks the cards in GVM, then sends the approval email for the cards that are there.
router.post('/fleet-applications/:id/approval-email', authenticate, requirePermission(PERM, 'update'), async (req, res) => {
  try {
    const application = await sendApprovalEmailAfterCheck({ id: req.params.id, sendPartial: req.body?.sendPartial === true, reviewer: req.user?.email || '' })
    res.json(application)
  } catch (err) {
    if (!err.status) {
      console.error('[fleet-applications] approval email failed:', err)
      return res.status(500).json({ error: 'The email could not be sent.' })
    }
    if (err.status >= 500) console.error('[fleet-applications] approval email problem:', err.message)
    const { status, message, code, missing, confirmed } = err
    res.status(status).json({ error: message, ...(code && { code }), ...(missing && { missing }), ...(confirmed && { confirmed }) })
  }
})

module.exports = router
