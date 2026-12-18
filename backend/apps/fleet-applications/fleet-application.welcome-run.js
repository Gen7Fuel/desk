// Sends the welcome email to applications that are waiting for it.
//
//  - Off unless FLEET_APPLICATIONS_WELCOME_EMAIL=true. An application only becomes "pending" if the switch
//    was on when it arrived, so switching it on never emails applications that came in earlier.
//  - Each application is claimed atomically before sending, so it is never sent twice by overlapping runs.
//  - A failure before the send is retried on later checks, up to MAX_ATTEMPTS. A send whose result is
//    unknown ("unsure") is never retried by itself: someone has to check the ar@ Sent Items.

const FleetApplication = require('./fleet-application.model')
const { sendWelcomeEmail } = require('./fleet-application.welcome')
const { welcomeEnabled } = require('./fleet-application.ingest')

const MAX_ATTEMPTS = 5
const SENDING_TIMEOUT_MS = 15 * 60 * 1000
const BATCH = 10

/** @returns {Promise<{sent: number, failed: number, unsure: number}>} */
async function sendPendingWelcomeEmails({ model = FleetApplication, send = sendWelcomeEmail, env = process.env, now = () => new Date() } = {}) {
  const counts = { sent: 0, failed: 0, unsure: 0 }
  if (!welcomeEnabled(env)) return counts

  // A run that died mid-send leaves "sending" behind. Whether the email left is unknown, so do not resend.
  await model.updateMany(
    { 'welcomeEmail.state': 'sending', 'welcomeEmail.lastAttemptAt': { $lt: new Date(now().getTime() - SENDING_TIMEOUT_MS) } },
    {
      $set: {
        'welcomeEmail.state': 'unsure',
        'welcomeEmail.error': 'The server stopped while sending. Check the ar@ Sent Items before sending it again.',
      },
    },
  )

  const waiting = await model
    .find({ clearedAt: null, 'welcomeEmail.state': { $in: ['pending', 'failed'] }, 'welcomeEmail.attempts': { $lt: MAX_ATTEMPTS } })
    .sort({ receivedAt: 1 })
    .limit(BATCH)
    .lean()

  for (const item of waiting) {
    const claimed = await model.findOneAndUpdate(
      { _id: item._id, clearedAt: null, 'welcomeEmail.state': { $in: ['pending', 'failed'] }, 'welcomeEmail.attempts': { $lt: MAX_ATTEMPTS } },
      { $set: { 'welcomeEmail.state': 'sending', 'welcomeEmail.lastAttemptAt': now() }, $inc: { 'welcomeEmail.attempts': 1 } },
      { new: true },
    )
    if (!claimed) continue

    try {
      await send({ to: claimed.email })
      await model.updateOne(
        { _id: claimed._id },
        { $set: { 'welcomeEmail.state': 'sent', 'welcomeEmail.sentAt': now(), 'welcomeEmail.error': '' } },
      )
      counts.sent += 1
    } catch (err) {
      const safe = err.safe === true
      // No address to send to will never get better by retrying.
      const hopeless = err.stage === 'recipient'
      await model.updateOne(
        { _id: claimed._id },
        {
          $set: {
            'welcomeEmail.state': safe ? 'failed' : 'unsure',
            'welcomeEmail.error': err.message,
            ...(hopeless ? { 'welcomeEmail.attempts': MAX_ATTEMPTS } : {}),
          },
        },
      )
      counts[safe ? 'failed' : 'unsure'] += 1
    }
  }
  return counts
}

module.exports = { MAX_ATTEMPTS, sendPendingWelcomeEmails }
