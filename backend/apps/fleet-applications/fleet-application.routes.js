const express = require('express')
const router = express.Router()
const FleetApplication = require('./fleet-application.model')
const { authenticate, requirePermission } = require('../../middleware/auth')

const { getStatus } = require('./fleet-application.mailbox')

const PERM = 'hub.fleetApplications'
const STATUSES = ['new', 'approved', 'rejected']

router.get('/fleet-applications', authenticate, requirePermission(PERM, 'read'), async (req, res) => {
  const applications = await FleetApplication.find().sort({ receivedAt: -1 })
  res.json(applications)
})

router.get('/fleet-applications/mailbox-status', authenticate, requirePermission(PERM, 'read'), (req, res) => {
  res.json(getStatus())
})

router.patch('/fleet-applications/:id', authenticate, requirePermission(PERM, 'update'), async (req, res) => {
  const { status, notes } = req.body || {}
  const update = {}

  if (status !== undefined) {
    if (!STATUSES.includes(status)) return res.status(400).json({ error: 'Invalid status' })
    update.status = status
    const reopened = status === 'new'
    update.reviewedBy = reopened ? '' : req.user?.email || ''
    update.reviewedAt = reopened ? null : new Date()
  }
  if (notes !== undefined) {
    if (typeof notes !== 'string') return res.status(400).json({ error: 'Invalid notes' })
    update.notes = notes
  }
  if (Object.keys(update).length === 0) return res.status(400).json({ error: 'Nothing to update' })

  const application = await FleetApplication.findByIdAndUpdate(req.params.id, update, { new: true })
  if (!application) return res.status(404).json({ error: 'Not found' })
  res.json(application)
})

module.exports = router
