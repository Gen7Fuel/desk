// Parses the "Fleet got a new submission" notification that Wix Forms sends.
// The body has a "Submission summary:" block where each field is a label line,
// a blank line, then the answer. Labels are matched by text, so field order
// does not matter and an unexpected label is kept rather than dropped.

const FIELD_LABELS = [
  { key: 'name', label: 'Your Name' },
  { key: 'email', label: 'Your Email' },
  { key: 'phone', label: 'Your Phone' },
  { key: 'companyName', label: 'Company name' },
  { key: 'firstNations', label: 'Are you part of a First Nations company, or First Nations Band?' },
  { key: 'bandNumber', label: 'If yes, please include a Band number' },
  { key: 'vehicles', label: 'Number of Vehicles' },
  { key: 'mainStation', label: 'Main Station' },
]

const REQUIRED_KEYS = ['name', 'email', 'companyName']

const SUBJECT_PATTERN = /^\s*(?:(?:fw|fwd)\s*:\s*)*fleet got a new submission\s*$/i

function norm(text) {
  return String(text).toLowerCase().replace(/[:\s]+$/g, '').replace(/\s+/g, ' ').trim()
}

const LABEL_BY_NORM = new Map(FIELD_LABELS.map((f) => [norm(f.label), f.key]))

function decodeEntities(text) {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
}

function htmlToText(html) {
  return decodeEntities(
    String(html)
      .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|tr|h[1-6]|li|table)>/gi, '\n\n')
      .replace(/<[^>]+>/g, ''),
  )
}

// Wix pads the preview text with zero-width characters.
function cleanLines(text) {
  return String(text)
    .replace(/[\u200b-\u200f\u2060\ufeff\u034f\u00ad]/g, '')
    .replace(/\r/g, '')
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
}

function isHtml(text) {
  return /<(html|body|div|p|br|table)[\s>/]/i.test(text)
}

function parseYesNo(value) {
  const v = value.trim().toLowerCase()
  if (['yes', 'y', 'true'].includes(v)) return true
  if (['no', 'n', 'false'].includes(v)) return false
  return null
}

function parseCount(value) {
  const digits = value.replace(/,/g, '').trim()
  return /^\d+$/.test(digits) ? Number(digits) : null
}

function isFleetApplicationSubject(subject) {
  return SUBJECT_PATTERN.test(subject || '')
}

/**
 * @param {string} body plain text or HTML body of the email
 * @returns {{ fields: object, extraFields: Array<{label:string,value:string}>, warnings: string[] }}
 */
function parseFleetApplicationBody(body) {
  const text = isHtml(body || '') ? htmlToText(body) : String(body || '')
  const lines = cleanLines(text)

  const start = lines.findIndex((l) => norm(l) === 'submission summary')
  const region = start === -1 ? lines : lines.slice(start + 1)
  const end = region.findIndex((l) => /^view submissions\b/i.test(l))
  const scoped = end === -1 ? region : region.slice(0, end)

  const raw = {}
  const extraFields = []
  let current = null // { key?: string, label: string, parts: string[] }

  const flush = () => {
    if (!current) return
    const value = current.parts.join(' ').trim()
    if (current.key) raw[current.key] = value
    else extraFields.push({ label: current.label, value })
    current = null
  }

  for (const line of scoped) {
    if (!line) continue
    const key = LABEL_BY_NORM.get(norm(line))
    if (key) {
      flush()
      current = { key, label: line, parts: [] }
    } else if (line.endsWith(':')) {
      // An answer never ends in a colon, so this is a question we do not know yet.
      flush()
      current = { label: line.replace(/:\s*$/, ''), parts: [] }
    } else if (current) {
      current.parts.push(line)
    }
  }
  flush()

  const warnings = []
  const fields = {
    name: raw.name || '',
    email: raw.email || '',
    phone: raw.phone || '',
    companyName: raw.companyName || '',
    firstNations: null,
    bandNumber: raw.bandNumber || '',
    vehicles: null,
    vehiclesRaw: raw.vehicles || '',
    mainStation: raw.mainStation || '',
  }

  for (const key of REQUIRED_KEYS) {
    if (!fields[key]) {
      warnings.push(`Missing ${FIELD_LABELS.find((f) => f.key === key).label}`)
    }
  }

  if (raw.firstNations !== undefined) {
    fields.firstNations = parseYesNo(raw.firstNations)
    if (fields.firstNations === null) {
      warnings.push(`Could not read First Nations answer: "${raw.firstNations}"`)
    }
  }

  if (raw.vehicles !== undefined) {
    fields.vehicles = parseCount(raw.vehicles)
    if (fields.vehicles === null) {
      warnings.push(`Could not read Number of Vehicles: "${raw.vehicles}"`)
    }
  }

  if (fields.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields.email)) {
    warnings.push(`Email does not look valid: "${fields.email}"`)
  }

  return { fields, extraFields, warnings }
}

module.exports = {
  FIELD_LABELS,
  isFleetApplicationSubject,
  parseFleetApplicationBody,
}
