// The "New Customer Account Request" email: sent to an applicant, from the ar@ mailbox, as soon as their
// Fleet Application arrives. It carries the credit application forms and fleet program information.
//
// It is built as a Microsoft Graph draft so that attachments over 3 MB can be uploaded in pieces, then sent.
// Only the final "send" call is the point of no return, so:
//   - a failure BEFORE send is safe to retry (the draft is cleaned up);
//   - a send whose answer never arrived is "uncertain" and is never retried automatically.

const fs = require('fs')
const path = require('path')
const { config, getAccessToken, stageError } = require('./fleet-application.mailbox')

const SUBJECT = 'New Customer Account Request'
const DIR = path.join(__dirname, 'welcome-email')

// `name` is what the applicant sees. The files are stored under plain names.
const ATTACHMENTS = [
  { file: '01-ar-application-letter.pdf', name: '1. AR Application Letter.pdf' },
  { file: '02a-credit-application.pdf', name: '2a. Gen7 Stations Credit Application - Revised.pdf' },
  { file: '03-authorized-vehicle-driver-list.pdf', name: '3. Authorized Vehicle & Driver List.pdf' },
  { file: '04-fleet-customer-discount-initiative.pdf', name: '4. Gen7 FLEET Customer  Discount Initiative Information.pdf' },
  { file: '05-fleet-program-basic-info.pdf', name: '5. Fleet Program Basic Info.pdf' },
]
const LOGO = { file: 'logo.png', name: 'image001.png', contentId: 'gen7-logo' }

const DIRECT_LIMIT = 3 * 1024 * 1024 // Graph accepts attachments below 3 MB in one request
const CHUNK = 3 * 320 * 1024 // upload pieces must be a multiple of 320 KiB and under 4 MB

const GRAPH = 'https://graph.microsoft.com/v1.0'

const BODY_HTML = `<div style="font-family:Aptos,Helvetica,Arial,sans-serif;font-size:11pt;color:#000000">
<p>Good Day Applicant,</p>
<p>Thank you for your interest in opening a customer account with our Gen7 fuel station, please find attached the requisite forms to be filled out and sent back to us once completed.</p>
<p>Please ensure to indicate an intended weekly credit limit on the form provided as well as your preferred station, for reference purposes.</p>
<p>Additional info on our Fleet card &amp; customer rebate program has also been attached, to fully inform you on all Gen7 stations have to offer.</p>
<p>Should you have any questions or concerns please do not hesitate to contact our offices.</p>
<p>Thank you for choosing Gen7 fuel stations and do have a great day.</p>
<p style="font-family:Helvetica,Arial,sans-serif;font-size:10pt">Regards,</p>
<p style="font-family:Helvetica,Arial,sans-serif;font-size:10pt">--<br><b>Mario Hamilton</b><br>Accounts Receivable Dept.</p>
<p style="font-family:Helvetica,Arial,sans-serif;font-size:10pt;color:#DE2516">(289) 812-4634 Ext.110<br><b style="color:#000000">Gen7 LP</b><br><img src="cid:${LOGO.contentId}" width="163" height="66" alt="Gen7"></p>
<p style="font-family:Helvetica,Arial,sans-serif;font-size:7.5pt;color:#999999">If you are not the intended recipient, you are hereby notified that any disclosure, copying, distribution or the taking of any action in reliance on the contents of this e-mail and attachments are strictly prohibited.</p>
</div>`

function loadFiles(dir = DIR) {
  return [...ATTACHMENTS.map((a) => ({ ...a, contentType: 'application/pdf' })), { ...LOGO, contentType: 'image/png', inline: true }].map((a) => ({
    ...a,
    bytes: fs.readFileSync(path.join(dir, a.file)),
  }))
}

// Errors carry `safe: true` when nothing was sent and trying again later is fine.
const fail = (message, stage, safe, httpStatus) => Object.assign(stageError(message, stage, httpStatus), { safe })

async function graph(fetchImpl, token, method, url, body, { safe = true } = {}) {
  let res
  try {
    res = await fetchImpl(url, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw fail('Could not reach Microsoft.', 'network', safe)
  }
  if (!res.ok) {
    const permission = res.status === 401 || res.status === 403
    throw fail(
      permission ? 'Microsoft refused permission to send from the ar@ mailbox.' : `Microsoft could not complete the request (${res.status}).`,
      'graph',
      true,
      res.status,
    )
  }
  return res.status === 204 || res.status === 202 ? {} : res.json().catch(() => ({}))
}

async function uploadLarge(fetchImpl, token, messageUrl, file) {
  const session = await graph(fetchImpl, token, 'POST', `${messageUrl}/attachments/createUploadSession`, {
    AttachmentItem: {
      attachmentType: 'file',
      name: file.name,
      size: file.bytes.length,
      contentType: file.contentType,
    },
  })
  if (!session.uploadUrl) throw fail('Microsoft did not open an upload for an attachment.', 'upload', true)
  for (let start = 0; start < file.bytes.length; start += CHUNK) {
    const end = Math.min(start + CHUNK, file.bytes.length)
    let res
    try {
      res = await fetchImpl(session.uploadUrl, {
        method: 'PUT',
        headers: {
          'Content-Length': String(end - start),
          'Content-Range': `bytes ${start}-${end - 1}/${file.bytes.length}`,
        },
        body: file.bytes.subarray(start, end),
      })
    } catch {
      throw fail('Could not reach Microsoft to upload an attachment.', 'upload', true)
    }
    if (!res.ok) throw fail(`Microsoft rejected an attachment upload (${res.status}).`, 'upload', true, res.status)
  }
}

/**
 * Sends the welcome email to one applicant.
 * @throws an error with `safe: true` when nothing was sent (retry is fine) and `safe: false` when the
 *         send may have gone through (never retry; check Sent Items).
 */
async function sendWelcomeEmail({ to }, { cfg = config(), fetchImpl = fetch, files } = {}) {
  if (!cfg.mailbox || !cfg.tenantId || !cfg.clientId || !cfg.clientSecret) {
    throw fail('The ar@ mailbox is not set up on the server, so the email cannot be sent.', 'config', true)
  }
  if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
    throw fail('The applicant has no valid email address to send to.', 'recipient', true)
  }
  const attachments = files || loadFiles()
  const token = await getAccessToken(cfg, fetchImpl).catch((err) => {
    throw fail(err.message, 'signin', true, err.httpStatus)
  })
  const userUrl = `${GRAPH}/users/${encodeURIComponent(cfg.mailbox)}`

  let draftId = ''
  try {
    const draft = await graph(fetchImpl, token, 'POST', `${userUrl}/messages`, {
      subject: SUBJECT,
      body: { contentType: 'HTML', content: BODY_HTML },
      toRecipients: [{ emailAddress: { address: to } }],
      replyTo: [{ emailAddress: { address: cfg.mailbox } }],
    })
    if (!draft.id) throw fail('Microsoft did not create the draft.', 'draft', true)
    draftId = draft.id
    const messageUrl = `${userUrl}/messages/${encodeURIComponent(draftId)}`

    for (const file of attachments) {
      if (file.bytes.length < DIRECT_LIMIT) {
        await graph(fetchImpl, token, 'POST', `${messageUrl}/attachments`, {
          '@odata.type': '#microsoft.graph.fileAttachment',
          name: file.name,
          contentType: file.contentType,
          contentBytes: file.bytes.toString('base64'),
          ...(file.inline ? { isInline: true, contentId: file.contentId } : {}),
        })
      } else {
        await uploadLarge(fetchImpl, token, messageUrl, file)
      }
    }
  } catch (err) {
    // Nothing has been sent. Remove the half-built draft so it does not sit in Drafts.
    if (draftId) {
      await fetchImpl(`${userUrl}/messages/${encodeURIComponent(draftId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => {})
    }
    throw err
  }

  // The point of no return. If the request never gets an answer, the email may or may not have gone out.
  let res
  try {
    res = await fetchImpl(`${userUrl}/messages/${encodeURIComponent(draftId)}/send`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    })
  } catch {
    throw fail('Could not confirm the email was sent. Check the ar@ Sent Items before sending it again.', 'send', false)
  }
  if (!res.ok) {
    await fetchImpl(`${userUrl}/messages/${encodeURIComponent(draftId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    }).catch(() => {})
    throw fail(`Microsoft would not send the email (${res.status}).`, 'send', true, res.status)
  }
}

module.exports = { SUBJECT, BODY_HTML, ATTACHMENTS, LOGO, sendWelcomeEmail, loadFiles }
