// Sends a decision email to the applicant from the ar@ mailbox over Microsoft Graph.
// The reply-to is the same ar@ address.

const { config, getAccessToken, stageError } = require('./fleet-application.mailbox')

async function sendDecisionEmail({ to, subject, html, attachments = [] }, { cfg = config(), fetchImpl = fetch } = {}) {
  if (!cfg.mailbox || !cfg.tenantId || !cfg.clientId || !cfg.clientSecret) {
    throw stageError('The ar@ mailbox is not set up on the server, so the email cannot be sent.', 'config')
  }
  if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
    throw stageError('The applicant has no valid email address to send to.', 'recipient')
  }

  const token = await getAccessToken(cfg, fetchImpl)
  let res
  try {
    res = await fetchImpl(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(cfg.mailbox)}/sendMail`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: {
          subject,
          body: { contentType: 'HTML', content: html },
          toRecipients: [{ emailAddress: { address: to } }],
          replyTo: [{ emailAddress: { address: cfg.mailbox } }],
          // Small files only (under 3 MB each), such as the signature logo.
          ...(attachments.length && {
            attachments: attachments.map((a) => ({ '@odata.type': '#microsoft.graph.fileAttachment', ...a })),
          }),
        },
        saveToSentItems: true,
      }),
    })
  } catch {
    throw stageError('Could not reach Microsoft to send the email. Check the mailbox Sent Items before retrying.', 'send')
  }
  if (res.status !== 202 && !res.ok) {
    const why = res.status === 403 || res.status === 401 ? 'Microsoft refused permission to send from the ar@ mailbox.' : `Microsoft could not send the email (${res.status}).`
    throw stageError(why, 'send', res.status)
  }
}

module.exports = { sendDecisionEmail }
