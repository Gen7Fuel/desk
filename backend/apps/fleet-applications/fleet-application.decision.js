// Runs a decision on an application: Approve, Extend or Decline.
//
// Order of work, and what a retry does:
//   1. Approve only: make sure the Sage customer exists (never creates a second one).
//   2. Approve only: create the customer in CStoreOffice through Hub (once).
//   3. Approve only: start the price book push for the station through Hub (once). It runs on in the
//      background for minutes; Desk follows it (see fleet-application.pricebook.js) and it never holds up the rest.
//   4. Approve only: create each fleet card in GVM, with its PIN, through Hub (once).
//   5. Send the email for that decision (never sends the same one twice).
//   6. Only after the email went out, record the new status.
// Each finished step is recorded, so a retry skips it: if step 3 fails the Sage and
// CStoreOffice customers and the cards already made are kept, and only the rest runs.
// Steps 2-5 of an approval can take minutes, so the web request runs them in the background.

const FleetApplication = require('./fleet-application.model')
const { ensureSageCustomer } = require('./fleet-application.sage')
const { createCsoCustomer } = require('./fleet-application.cso')
const { ensureGvmCard, startPricebook, checkGvmCards, ensureGvmAccount } = require('./fleet-application.gvm')
const { buildApproval, sortCards, conflictMessage } = require('./fleet-application.approval')
const { isEmailReady, renderEmail } = require('./fleet-application.emails')
const { sendDecisionEmail } = require('./fleet-application.mailer')

const DECISIONS = {
  approve: { status: 'approved', email: 'approved', from: ['new', 'extended'] },
  decline: { status: 'declined', email: 'declined', from: ['new', 'extended'] },
  extend: { status: 'extended', email: 'extended', from: ['new'] },
}

const LOCK_MS = 2 * 60 * 1000
const HEARTBEAT_MS = 30 * 1000

const problem = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra })

async function decide(
  { id, decision, linkExisting = false, reviewer = '', address = '', province = '', approval: typed },
  { model = FleetApplication, ensureCustomer = ensureSageCustomer, createCso = createCsoCustomer, ensureCard = ensureGvmCard, startBook = startPricebook, checkCards = checkGvmCards, ensureAccount = ensureGvmAccount, send = sendDecisionEmail, render = renderEmail, ready = isEmailReady, now = () => new Date(), background = false } = {},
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

  const release = () => model.updateOne({ _id: id }, { decisionLockedAt: null })
  let handedOff = false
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

    const plain = typeof app.toObject === 'function' ? app.toObject() : app
    const approval = decision === 'approve' ? buildApproval(typed, plain.approval) : null

    // A card number that belongs to someone else stops everything before anything is created.
    const toCreate = approval ? approval.cards.filter((c) => !c.gvmCreatedAt).map((c) => c.number) : []
    if (toCreate.length) {
      let found
      try {
        found = await checkCards(toCreate)
      } catch (err) {
        throw problem(502, `Could not check the cards in GVM, so nothing was done. ${err.message}`, { code: 'gvm_failed' })
      }
      const other = sortCards(found, approval.gvmAccount, approval.newGvmAccount && !approval.gvmAccountReadyAt).find((c) => c.state === 'other')
      if (other) throw problem(409, conflictMessage(other), { code: 'card_conflict' })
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

    // Everything after Sage.
    const finish = async () => {
    const step = async (name) => {
      if (approval) await model.updateOne({ _id: id }, { approvalProgress: { state: 'running', step: name, error: '', updatedAt: now() } })
    }
    if (approval) await model.updateOne({ _id: id }, { approval })

    if (decision === 'approve' && !app.csoCreatedAt) {
      await step('Creating the CStoreOffice customer')
      const sageId = customerId || app.sageCustomerId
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

    if (approval?.newGvmAccount && !approval.gvmAccountReadyAt) {
      await step('Creating the GVM account')
      // The code is the number part of the Sage customer ID, like the CStoreOffice customer number.
      const code = String(customerId || app.sageCustomerId || '').replace(/\D/g, '')
      let made
      try {
        made = await ensureAccount({ name: approval.gvmAccount, code, numbered: true })
      } catch (err) {
        throw problem(502, `GVM account: ${err.message}`, { code: 'gvm_failed' })
      }
      // GVM adds 2, 3 ... when the name is taken. The name it really used is the one the cards go under.
      if (made?.name) approval.gvmAccount = made.name
      approval.gvmAccountReadyAt = now()
      await model.updateOne({ _id: id }, { approval })
    }

    if (approval && !app.pricebook?.jobId) {
      await step('Starting the price book push')
      try {
        const job = await startBook(approval.csoCode)
        await model.updateOne(
          { _id: id },
          { pricebook: { jobId: job.id, state: 'running', startedAt: now(), finishedAt: null, checkedAt: null, warned: false, error: '' } },
        )
      } catch (err) {
        // The price book can be pushed by hand in CStoreOffice, so this never stops the approval.
        console.error('[fleet-applications] price book push did not start:', err.message)
        await model.updateOne({ _id: id }, { pricebook: { jobId: '', state: 'failed', startedAt: now(), finishedAt: now(), checkedAt: now(), warned: false, error: 'not_started' } })
      }
    }

    if (approval) {
      for (const [index, card] of approval.cards.entries()) {
        if (card.gvmCreatedAt) continue
        await step(`Creating GVM card ${index + 1} of ${approval.cards.length}`)
        try {
          await ensureCard({ accountName: approval.gvmAccount, cardNumber: card.number, driverName: card.driverName })
        } catch (err) {
          throw problem(502, `Card ${card.number}: ${err.message}`, { code: 'gvm_failed' })
        }
        card.gvmCreatedAt = now()
        await model.updateOne({ _id: id }, { approval })
      }
    }

    await step('Sending the approval email')
    const email = render(rule.email, { app: approval ? { ...plain, approval } : app, customerId: customerId || app.sageCustomerId })
    try {
      await send({ to: app.email, subject: email.subject, html: email.html, attachments: email.attachments })
    } catch (err) {
      throw problem(502, err.message, { code: 'email_failed', sageCustomerId: customerId || app.sageCustomerId || '' })
    }

    const sentAt = now()
    return model.findByIdAndUpdate(
      id,
      {
        status: rule.status,
        [`emailsSent.${rule.email}`]: sentAt,
        reviewedBy: reviewer,
        reviewedAt: sentAt,
        ...(approval && { approvalProgress: { state: 'idle', step: '', error: '', updatedAt: sentAt } }),
      },
      { new: true },
    )
    }

    // Keeps the lock, and the "still working" time, fresh while the slow steps run.
    const run = async () => {
      const beat = approval && setInterval(() => {
        model.updateOne({ _id: id }, { decisionLockedAt: now(), 'approvalProgress.updatedAt': now() }).catch(() => {})
      }, HEARTBEAT_MS)
      try {
        return await finish()
      } catch (err) {
        if (approval) {
          const error = err.status ? err.message : 'The approval could not be completed.'
          await model.updateOne({ _id: id }, { approvalProgress: { state: 'failed', step: '', error, updatedAt: now() } }).catch(() => {})
        }
        throw err
      } finally {
        if (beat) clearInterval(beat)
      }
    }

    if (!approval || !background) return await run()

    const started = await model.findByIdAndUpdate(
      id,
      { approval, approvalProgress: { state: 'running', step: 'Starting', error: '', updatedAt: now() } },
      { new: true },
    )
    handedOff = true
    run()
      .catch((err) => console.error('[fleet-applications] approval failed:', err.message))
      .finally(() => release().catch(() => {}))
    return started
  } finally {
    if (!handedOff) await release()
  }
}

module.exports = { DECISIONS, decide }
