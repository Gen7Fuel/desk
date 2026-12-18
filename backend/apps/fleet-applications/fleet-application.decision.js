// Runs a decision on an application: Approve, Extend or Decline.
//
// Order of work, and what a retry does:
//   1. Approve only: make sure the Sage customer exists (never creates a second one).
//   2. Approve only: create the customer in CStoreOffice through Hub (once).
//   3. Send the email for that decision (never sends the same one twice).
//   4. Only after the email went out, record the new status.
// Each finished step is recorded, so a retry skips it: if step 2 fails the
// Sage customer is kept and only steps 2-4 run again.

const FleetApplication = require('./fleet-application.model')
const { ensureSageCustomer } = require('./fleet-application.sage')
const { createCsoCustomer } = require('./fleet-application.cso')
const { isEmailReady, renderEmail } = require('./fleet-application.emails')
const { sendDecisionEmail } = require('./fleet-application.mailer')

const DECISIONS = {
  approve: { status: 'approved', email: 'approved', from: ['new', 'extended'] },
  decline: { status: 'declined', email: 'declined', from: ['new', 'extended'] },
  extend: { status: 'extended', email: 'extended', from: ['new'] },
}

const LOCK_MS = 2 * 60 * 1000

const problem = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra })

async function decide(
  { id, decision, linkExisting = false, reviewer = '', address = '', province = '' },
  { model = FleetApplication, ensureCustomer = ensureSageCustomer, createCso = createCsoCustomer, send = sendDecisionEmail, render = renderEmail, ready = isEmailReady, now = () => new Date() } = {},
) {
  const rule = DECISIONS[decision]
  if (!rule) throw problem(400, 'Unknown decision.')

  // Check the wording exists before anything is touched, including Sage.
  if (!ready(rule.email)) throw problem(503, 'The email for this decision has not been set up yet, so nothing was done.')

  const at = now()
  const app = await model.findOneAndUpdate(
    { _id: id, clearedAt: null, $or: [{ decisionLockedAt: null }, { decisionLockedAt: { $lt: new Date(at.getTime() - LOCK_MS) } }] },
    { decisionLockedAt: at },
    { new: true },
  )
  if (!app) {
    const exists = await model.exists({ _id: id })
    throw exists ? problem(409, 'A decision is already being processed for this application.') : problem(404, 'Application not found.')
  }

  try {
    if (!rule.from.includes(app.status)) {
      throw problem(409, `This application is already ${app.status}, so it cannot be ${rule.status}.`)
    }
    if (app.emailsSent?.[rule.email]) {
      throw problem(409, 'This email has already been sent.')
    }

    // Approve needs an address and province for CStoreOffice, unless that step is already done.
    const useAddress = String(address || app.address || '').trim()
    const useProvince = String(province || app.province || '').trim()
    if (decision === 'approve' && !app.csoCreatedAt && (!useAddress || !useProvince)) {
      throw problem(400, 'Enter the customer address and province before approving.', { code: 'address_required' })
    }

    let customerId = ''
    if (decision === 'approve') {
      const result = await ensureCustomer(app, { linkExisting })
      if (result.outcome === 'exists') {
        throw problem(409, `A customer named "${app.companyName}" already exists in Sage Intacct.`, {
          code: 'sage_customer_exists',
          existing: result.existing.map((c) => ({ id: c.id, name: c.name, status: c.status })),
        })
      }
      customerId = result.customerId
      if (result.outcome !== 'linked') {
        await model.updateOne(
          { _id: id },
          { sageCustomerId: result.customerId, sageCustomerKey: result.customerKey || '', sageCustomerCreatedAt: now() },
        )
      }
    }

    if (decision === 'approve' && !app.csoCreatedAt) {
      const sageId = customerId || app.sageCustomerId
      const plain = typeof app.toObject === 'function' ? app.toObject() : app
      let cso
      try {
        cso = await createCso({ app: { ...plain, address: useAddress, province: useProvince }, sageCustomerId: sageId })
      } catch (err) {
        // Keep what AR typed, so the retry is pre-filled.
        await model.updateOne({ _id: id }, { address: useAddress, province: useProvince })
        throw problem(502, err.message, { code: 'cso_failed', sageCustomerId: sageId })
      }
      await model.updateOne(
        { _id: id },
        { address: useAddress, province: useProvince, csoCustomerNumber: cso.customerNumber, csoCreatedAt: now() },
      )
    }

    const email = render(rule.email, { app, customerId })
    try {
      await send({ to: app.email, subject: email.subject, html: email.html, attachments: email.attachments })
    } catch (err) {
      throw problem(502, err.message, { code: 'email_failed', sageCustomerId: customerId || app.sageCustomerId || '' })
    }

    const sentAt = now()
    return await model.findByIdAndUpdate(
      id,
      { status: rule.status, [`emailsSent.${rule.email}`]: sentAt, reviewedBy: reviewer, reviewedAt: sentAt },
      { new: true },
    )
  } finally {
    await model.updateOne({ _id: id }, { decisionLockedAt: null })
  }
}

module.exports = { DECISIONS, decide }
