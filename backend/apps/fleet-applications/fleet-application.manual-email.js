// "Check GVM and send email": for an approval that stopped part-way (for example on a card).
//
// The approval email carries a letter with the card numbers and PINs, so it must never promise cards
// that are not there. This asks GVM about every card on the application, then:
//   - every card is on the customer's GVM account -> sends the email with all of them;
//   - some are missing                            -> sends nothing and lists them, unless the person says to
//                                                    send for the cards that do exist (sendPartial);
//   - none exist (but the application has cards)  -> never sends.
// The letter is built only from cards GVM showed. Sage and CStoreOffice must already be done.

const FleetApplication = require('./fleet-application.model')
const { checkGvmCards } = require('./fleet-application.gvm')
const { sortCards } = require('./fleet-application.approval')
const { isEmailReady, renderEmail } = require('./fleet-application.emails')
const { sendDecisionEmail } = require('./fleet-application.mailer')

const LOCK_MS = 2 * 60 * 1000
const problem = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra })

async function sendApprovalEmailAfterCheck(
  { id, sendPartial = false, reviewer = '' },
  { model = FleetApplication, checkCards = checkGvmCards, send = sendDecisionEmail, render = renderEmail, ready = isEmailReady, now = () => new Date() } = {},
) {
  if (!ready('approved')) throw problem(503, 'The approval email has not been set up yet, so nothing was done.')

  const at = now()
  const app = await model.findOneAndUpdate(
    { _id: id, clearedAt: null, $or: [{ decisionLockedAt: null }, { decisionLockedAt: { $lt: new Date(at.getTime() - LOCK_MS) } }] },
    { decisionLockedAt: at },
    { new: true },
  )
  if (!app) {
    const exists = await model.exists({ _id: id })
    throw exists ? problem(409, 'This application is being processed right now. Try again in a minute.') : problem(404, 'Application not found.')
  }

  try {
    const plain = typeof app.toObject === 'function' ? app.toObject() : app
    const approval = plain.approval
    if (!['new', 'extended'].includes(plain.status) || plain.emailsSent?.approved) {
      throw problem(409, 'The approval email has already been sent, or this application cannot be approved.')
    }
    if (!approval?.gvmAccount || !plain.sageCustomerId || !plain.csoCreatedAt) {
      throw problem(409, 'The Sage and CStoreOffice customers must be created first. Press Approve to finish those steps.', { code: 'not_ready' })
    }
    if (approval.newGvmAccount && !approval.gvmAccountReadyAt) {
      throw problem(409, 'The GVM account has not been created yet. Press Approve to finish that step.', { code: 'not_ready' })
    }

    // Ask GVM which of the cards are really there, on this customer's account.
    const wanted = approval.cards || []
    let confirmed = []
    let missing = []
    if (wanted.length) {
      let found
      try {
        found = await checkCards(wanted.map((c) => c.number))
      } catch (err) {
        throw problem(502, `Could not check the cards in GVM, so no email was sent. ${err.message}`, { code: 'gvm_failed' })
      }
      const sorted = new Map(sortCards(found, approval.gvmAccount, false).map((c) => [c.number, c]))
      confirmed = wanted.filter((c) => sorted.get(c.number)?.state === 'ours')
      missing = wanted
        .filter((c) => sorted.get(c.number)?.state !== 'ours')
        .map((c) => ({ number: c.number, ...(sorted.get(c.number)?.accountName && { accountName: sorted.get(c.number).accountName }) }))
    }

    if (missing.length && !sendPartial) {
      throw problem(409, `${missing.length} of ${wanted.length} cards are not on the GVM account "${approval.gvmAccount}". No email was sent.`, {
        code: 'cards_missing',
        missing,
        confirmed: confirmed.map((c) => c.number),
      })
    }
    if (wanted.length && !confirmed.length) {
      throw problem(409, 'None of the cards are on the GVM account yet, so there is nothing to send. No email was sent.', { code: 'no_cards', missing, confirmed: [] })
    }

    // What is sent is what GVM showed.
    const sentApproval = { ...approval, cards: confirmed.map((c) => ({ ...c, gvmCreatedAt: c.gvmCreatedAt || at })) }
    const email = render('approved', { app: { ...plain, approval: sentApproval }, customerId: plain.sageCustomerId })
    try {
      await send({ to: plain.email, subject: email.subject, html: email.html, attachments: email.attachments })
    } catch (err) {
      throw problem(502, err.message, { code: 'email_failed' })
    }

    const sentAt = now()
    return await model.findByIdAndUpdate(
      id,
      {
        approval: sentApproval,
        status: 'approved',
        'emailsSent.approved': sentAt,
        reviewedBy: reviewer,
        reviewedAt: sentAt,
        approvalProgress: { state: 'idle', step: '', error: '', updatedAt: sentAt },
      },
      { new: true },
    )
  } finally {
    await model.updateOne({ _id: id }, { decisionLockedAt: null }).catch(() => {})
  }
}

module.exports = { sendApprovalEmailAfterCheck }
