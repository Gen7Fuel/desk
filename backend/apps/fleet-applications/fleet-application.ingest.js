const FleetApplication = require('./fleet-application.model')
const { isFleetApplicationSubject, parseFleetApplicationBody } = require('./fleet-application.parser')

const SENDER = 'info@wix-forms.com'

// The welcome email is off unless this is switched on. Kept here (not in the sender) so ingest does not
// load the mailbox code, which itself loads ingest.
function welcomeEnabled(env = process.env) {
  return String(env.FLEET_APPLICATIONS_WELCOME_EMAIL || '').toLowerCase() === 'true'
}

/**
 * Turns one mailbox message into a Fleet Application.
 * @returns {Promise<'created'|'duplicate'|'ignored'>}
 */
async function ingestMessage(message, { model = FleetApplication, welcome = welcomeEnabled() } = {}) {
  const from = String(message?.from?.emailAddress?.address || '').toLowerCase()
  if (from !== SENDER || !isFleetApplicationSubject(message.subject)) return 'ignored'

  const messageId = message.internetMessageId || message.id
  if (!messageId) return 'ignored'

  if (await model.exists({ messageId })) return 'duplicate'

  const { fields, extraFields, warnings } = parseFleetApplicationBody(message.body?.content || '')
  const receivedAt = message.receivedDateTime ? new Date(message.receivedDateTime) : new Date()

  try {
    // Only applications that arrive while the welcome email is switched on are ever sent it.
    await model.create({ messageId, receivedAt, ...fields, extraFields, warnings, welcomeEmail: { state: welcome ? 'pending' : 'none' } })
  } catch (err) {
    if (err.code === 11000) return 'duplicate'
    throw err
  }
  return 'created'
}

module.exports = { SENDER, ingestMessage, welcomeEnabled }
