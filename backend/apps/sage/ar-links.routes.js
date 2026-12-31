const express = require('express')
const { authenticate, requirePermission } = require('../../middleware/auth')
const ArCustomerLink = require('./ar-links.model')

const MAX_LINKS = 1000

// Names are compared ignoring case, extra spaces and HTML escaping.
const linkKey = (name) =>
  name.replace(/&amp;/gi, '&').replace(/&#0?39;/g, "'").replace(/\s+/g, ' ').trim().toLowerCase()

const text = (value) => (typeof value === 'string' ? value.trim().slice(0, 200) : '')

function createRouter(model = ArCustomerLink) {
  const router = express.Router()
  router.use(authenticate, requirePermission('hub.intacct', 'read'))
  const write = requirePermission('hub.intacct', 'update')

  router.get('/', async (req, res) => {
    try {
      return res.json({ links: await model.find().sort({ key: 1 }).lean() })
    } catch (err) {
      console.error('[sage/ar-links] list failed:', err)
      return res.status(500).json({ message: 'Could not load customer links.' })
    }
  })

  // Creates or changes links, one per name.
  router.put('/', write, async (req, res) => {
    const input = req.body?.links
    if (!Array.isArray(input) || input.length === 0 || input.length > MAX_LINKS) {
      return res.status(400).json({ message: `Send between 1 and ${MAX_LINKS} links.` })
    }
    const links = input.map((link) => ({
      key: linkKey(text(link?.name)),
      name: text(link?.name),
      csoCustomerId: text(link?.csoCustomerId),
      sageCustomerId: text(link?.sageCustomerId),
      sageCustomerName: text(link?.sageCustomerName),
      updatedBy: String(req.user.email || req.user.userId || ''),
    }))
    if (links.some((l) => !l.key || !/^[A-Za-z0-9_-]+$/.test(l.sageCustomerId))) {
      return res.status(400).json({ message: 'Every link needs a name and an Intacct customer.' })
    }
    try {
      await model.bulkWrite(
        links.map((link) => ({
          updateOne: { filter: { key: link.key }, update: { $set: link }, upsert: true },
        })),
      )
      return res.json({ saved: links.length })
    } catch (err) {
      console.error('[sage/ar-links] save failed:', err)
      return res.status(500).json({ message: 'Could not save customer links.' })
    }
  })

  router.delete('/:id', write, async (req, res) => {
    if (!/^[a-f0-9]{24}$/i.test(req.params.id)) {
      return res.status(400).json({ message: 'Invalid link.' })
    }
    try {
      await model.deleteOne({ _id: req.params.id })
      return res.json({ deleted: true })
    } catch (err) {
      console.error('[sage/ar-links] delete failed:', err)
      return res.status(500).json({ message: 'Could not remove the customer link.' })
    }
  })

  return router
}

module.exports = createRouter()
module.exports.createRouter = createRouter
module.exports.linkKey = linkKey
