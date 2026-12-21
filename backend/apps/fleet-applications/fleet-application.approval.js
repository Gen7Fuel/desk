// What AR types to approve an application: station, credit limit, the GVM account and the new fleet cards.

// Card numbers are 16 digits. AR types only the end; the start is always the same.
const CARD_PREFIX = '777689000000'
const MIN_DIGITS = 4
const MAX_DIGITS = 8
const MAX_CARDS = 50

const invalid = (message) => Object.assign(new Error(message), { status: 400, code: 'approval_invalid' })
const text = (value, max) => String(value ?? '').trim().slice(0, max)

// "1901" -> 7776890000001901, "21901" -> 7776890000021901
function fullCardNumber(ending) {
  const digits = String(ending ?? '').trim()
  if (!new RegExp(`^\\d{${MIN_DIGITS},${MAX_DIGITS}}$`).test(digits)) return null
  return CARD_PREFIX.slice(0, 16 - digits.length) + digits
}

/**
 * Checks what was typed against what an earlier attempt already did.
 * A card that already exists in GVM must stay in the list, and keeps the name it was created with.
 */
function buildApproval(input, previous = {}) {
  const station = text(input?.station, 100)
  if (!station) throw invalid('Choose the station.')
  // The CStoreOffice code of the station, from Hub's site settings.
  const csoCode = text(input?.csoCode, 10)
  if (!/^\d{3,8}$/.test(csoCode)) throw invalid('Choose the station from the list, so its CStoreOffice code is known.')

  const rawLimit = String(input?.creditLimit ?? '').replace(/[$,\s]/g, '')
  const creditLimit = rawLimit === '' ? null : Number(rawLimit)
  if (creditLimit !== null && !(creditLimit > 0 && creditLimit < 100000000)) throw invalid('The credit limit must be a number, or left empty.')

  const gvmAccount = text(input?.gvmAccount, 200)
  if (!gvmAccount) throw invalid('Choose the GVM account, or type a name for a new one.')
  // A new account is created in GVM during the approval. Once it exists it stays as it is.
  const newGvmAccount = Boolean(previous?.gvmAccountReadyAt ? previous.newGvmAccount : input?.newGvmAccount)
  if (newGvmAccount && gvmAccount.length > 100) throw invalid('The GVM account name is too long.')
  const gvmAccountReadyAt = previous?.gvmAccountReadyAt || null
  if (gvmAccountReadyAt && previous.gvmAccount !== gvmAccount) {
    throw invalid(`The GVM account "${previous.gvmAccount}" was already created, so the account cannot be changed.`)
  }

  // No cards is allowed: the account is set up and no cards are made.
  const typed = Array.isArray(input?.cards) ? input.cards : []
  if (typed.length > MAX_CARDS) throw invalid(`No more than ${MAX_CARDS} cards at once.`)

  const done = new Map((previous?.cards || []).filter((c) => c.gvmCreatedAt).map((c) => [c.number, c]))
  if (done.size && previous.gvmAccount !== gvmAccount) {
    throw invalid(`Cards were already created under the GVM account "${previous.gvmAccount}", so the account cannot be changed.`)
  }

  const seen = new Set()
  const cards = typed.map((card, index) => {
    const number = fullCardNumber(card?.ending)
    if (!number) throw invalid(`Card ${index + 1}: type the last ${MIN_DIGITS} to ${MAX_DIGITS} digits of the card number.`)
    if (seen.has(number)) throw invalid(`Card ${index + 1}: the same card number is listed twice.`)
    seen.add(number)
    const created = done.get(number)
    return {
      number,
      driverName: created ? created.driverName : text(card?.driverName, 100) || `Driver #${index + 1}`,
      vehicle: text(card?.vehicle, 40),
      makeModel: text(card?.makeModel, 80),
      gvmCreatedAt: created?.gvmCreatedAt || null,
    }
  })

  const missing = [...done.keys()].find((number) => !seen.has(number))
  if (missing) throw invalid(`Card ${missing} was already created in GVM, so it has to stay in the list.`)

  return { station, csoCode, creditLimit, gvmAccount, newGvmAccount, gvmAccountReadyAt, cards }
}

const norm = (value) => String(value ?? '').replace(/\s+/g, ' ').trim().toLowerCase()

/**
 * Looks at what GVM said about each card number and sorts it:
 * 'free' (not in GVM), 'ours' (already on this account), 'other' (belongs to another account).
 * With a brand-new account, a card that exists anywhere belongs to another account.
 */
function sortCards(found, gvmAccount, newAccount) {
  return found.map((card) => {
    if (!card.exists) return { number: card.cardNumber, state: 'free' }
    const ours = !newAccount && norm(card.accountName) === norm(gvmAccount)
    return { number: card.cardNumber, state: ours ? 'ours' : 'other', accountName: card.accountName || '' }
  })
}

const conflictMessage = (card) => `Card ${card.number} is assigned to another account in GVM: ${card.accountName || 'unknown account'}.`

module.exports = { CARD_PREFIX, MIN_DIGITS, MAX_DIGITS, fullCardNumber, buildApproval, sortCards, conflictMessage }
