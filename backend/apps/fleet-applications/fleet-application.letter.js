// Builds the Word welcome letter that goes with the approval email, from approval-email/welcome-letter.docx.
// The template holds {{customer}}, {{station}} and {{limit}}, and one table row holding the card fields.

const fs = require('fs')
const path = require('path')
const { readZip, writeZip } = require('./fleet-application.zip')

const TEMPLATE = path.join(__dirname, 'approval-email', 'welcome-letter.docx')
const LETTER_NAME = 'Station Fleet Customer Welcome Letter.docx'

const xml = (value) =>
  String(value ?? '')
    // characters Word refuses to open
    .replace(/[^\t\n\r\x20-\uD7FF\uE000-\uFFFD]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')

// "We Wai Kai Station" and "We Wai Kai" both read "We Wai Kai Station" in the letter.
const stationName = (value) => String(value || '').trim().replace(/\s+station$/i, '')

function money(value) {
  const amount = Number(value)
  return amount > 0 ? `$${amount.toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : ''
}

const fill = (text, values) => text.replace(/\{\{(\w+)\}\}/g, (match, key) => (key in values ? xml(values[key]) : match))

/** @param {{customer: string, station: string, creditLimit: number|null, cards: Array<{number, driverName, vehicle, makeModel}>}} details */
function buildLetter({ customer, station, creditLimit, cards }, template = fs.readFileSync(TEMPLATE)) {
  const entries = readZip(template)
  const document = entries.find((e) => e.name === 'word/document.xml')
  let body = document.data.toString('utf8')

  const rows = body.match(/<w:tr[ >].*?<\/w:tr>/gs) || []
  const cardRow = rows.find((row) => row.includes('{{card}}'))
  if (!cardRow) throw new Error('The welcome letter template has no card row')
  const filledRows = cards
    .map((card) =>
      fill(cardRow, {
        card: `${card.number.slice(0, 12)}-${card.number.slice(12)}`,
        customer,
        driver: card.driverName,
        vehicle: card.vehicle,
        makeModel: card.makeModel,
        pin: card.number.slice(-4),
      }),
    )
    .join('')
  body = body.replace(cardRow, () => filledRows)

  // With no credit limit the whole line is left out.
  const limit = money(creditLimit)
  if (!limit) body = body.replace(/<w:p[ >](?:(?!<\/w:p>).)*?\{\{limit\}\}.*?<\/w:p>/s, '')

  document.data = Buffer.from(fill(body, { customer, station: stationName(station), limit }), 'utf8')
  return writeZip(entries)
}

module.exports = { LETTER_NAME, TEMPLATE, buildLetter, money, stationName }
