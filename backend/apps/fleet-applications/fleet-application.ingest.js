const FleetApplication = require('./fleet-application.model')
const { isFleetApplicationSubject, parseFleetApplicationBody } = require('./fleet-application.parser')

const SENDER = 'info@wix-forms.com'

/**
 * Turns one mailbox message into a Fleet Application.
 * @returns {Promise<'created'|'duplicate'|'ignored'>}
 */
async function ingestMessage(message, { model = FleetApplication } = {}) {
  const from = String(message?.from?.emailAddress?.address || '').toLowerCase()
  if (from !== SENDER || !isFleetApplicationSubject(message.subject)) return 'ignored'

  const messageId = message.internetMessageId || message.id
  if (!messageId) return 'ignored'

  if (await model.exists({ messageId })) return 'duplicate'

  const { fields, extraFields, warnings } = parseFleetApplicationBody(message.body?.content || '')
  const receivedAt = message.receivedDateTime ? new Date(message.receivedDateTime) : new Date()

  try {
    await model.create({ messageId, receivedAt, ...fields, extraFields, warnings })
  } catch (err) {
    if (err.code === 11000) return 'duplicate'
    throw err
  }
  return 'created'
}

module.exports = { SENDER, ingestMessage }
