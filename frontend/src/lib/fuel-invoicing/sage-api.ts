import { deliveredLitres, validateDeliveredLitres } from './litres'
import type { FuelInvoiceCustomerMapping } from './customer-mappings-api'
import type { ExtractedFields } from './types'
import { apiFetch } from '@/lib/api'

// ─── Shared types ─────────────────────────────────────────────────────────────

interface SageResult {
  'ia::result': {
    key: string
    id: string
    href: string
  }
  'ia::meta': {
    totalCount: number
    totalSuccess?: number
    totalError?: number
  }
}

// ─── Intacct entity ──────────────────────────────────────────────────────────

export const SAGE_ENTITIES = {
  A210: 'Production (A210)',
  T010: 'Test (T010)',
} as const
export type SageEntityId = keyof typeof SAGE_ENTITIES
const PRODUCTION_ENTITY_ID: SageEntityId = 'A210'

// ─── Shared helpers ───────────────────────────────────────────────────────────

/** Strips currency symbols / commas and parses to a number. Returns 0 on failure. */
function parseCurrency(val: string | null | undefined): number {
  if (!val) return 0
  return parseFloat(val.replace(/[^0-9.-]/g, '')) || 0
}

/** Converts "MM/DD/YYYY" (or already-ISO) to "YYYY-MM-DD". */
function toISODate(val: string | null | undefined): string {
  if (!val) return ''
  const m = val.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
  if (m) return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`
  return val.trim()
}

/** Parses the numeric day count out of a Terms string like "Net 5 Days". */
function parseDueDays(terms: string | null | undefined): number {
  if (!terms) return 0
  const m = terms.match(/\d+/)
  return m ? parseInt(m[0], 10) : 0
}

/** Adds n days to an ISO date string "YYYY-MM-DD". */
function addDays(isoDate: string, days: number): string {
  if (!isoDate) return ''
  const d = new Date(isoDate + 'T00:00:00')
  d.setDate(d.getDate() + days)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function cleanShipToName(value: string): string {
  return value.trim().replace(/\s+/gu, ' ')
}

function normalizeShipToName(value: string): string {
  return cleanShipToName(value).toLowerCase()
}

function parseShipToSiteName(shipTo: string | null | undefined): string {
  if (!shipTo) return ''
  const trimmed = shipTo.trim()
  const normalized = normalizeShipToName(trimmed)
  const known = Object.keys(CUSTOMER_ID_MAP)
    .sort((a, b) => b.length - a.length)
    .find((name) => normalized.startsWith(normalizeShipToName(name)))
  if (known) return known
  const m = trimmed.match(/^(.*?LP)\b/)
  return m ? m[1].trim() : trimmed
}

/**
 * Creates an attachment in Sage Intacct under the company-config folder.
 * Returns the attachment key to be used in subsequent API calls.
 *
 * @param base64     - Raw base64 string of the file (no data-URI prefix).
 * @param filename   - Base name WITHOUT extension (e.g. "NSP Invoice - AP - 12345 - 2026-03-09 14-30").
 * @param extension  - File extension WITHOUT leading dot (e.g. "pdf").
 * @returns          - The attachment key (e.g. "17").
 */
export async function createAttachment(
  base64: string,
  filename: string,
  extension: string,
  sageToken: string,
): Promise<string> {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const shortId = `NSP-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`

  const body = {
    id: shortId,
    name: filename,
    folder: { key: '184' },
    files: [
      {
        name: `${filename}.${extension}`,
        data: base64,
      },
    ],
  }

  const res = await apiFetch('/api/sage/attachment', {
    method: 'POST',
    body: JSON.stringify({ ...body, sageToken }),
  })

  const data: SageResult = await res.json().catch(() => null)

  if (!res.ok) {
    throw new Error(
      (data as unknown as { message?: string } | null)?.message ??
        `Sage attachment failed (${res.status})`,
    )
  }

  return data['ia::result'].key
}

// ─── Step 2 ──────────────────────────────────────────────────────────────────

/**
 * Creates an accounts-payable bill in Sage Intacct.
 * Returns the bill key to be used in subsequent API calls.
 *
 * @param fields        - Extracted PDF fields.
 * @param attachmentKey - Key returned by createAttachment (step 1).
 * @returns             - The bill key (e.g. "299").
 */
export async function createBill(
  fields: ExtractedFields,
  attachmentKey: string,
  sageToken: string,
  siteName = parseShipToSiteName(fields.shipTo),
  entityId: SageEntityId = PRODUCTION_ENTITY_ID,
): Promise<string> {
  const manifest = fields.manifest ?? 'Unknown'
  const referenceNumber = `BOL # ${manifest} - ${siteName}`
  const billDate = toISODate(fields.billDate)
  const dueDate = addDays(billDate, parseDueDays(fields.terms))

  const productLineAmount =
    parseCurrency(fields.productTotal) + parseCurrency(fields.taxFeeTotal)
  const freightLineAmount =
    parseCurrency(fields.freightTotal) + parseCurrency(fields.surcharges)

  const sharedTaxEntry = [
    {
      baseTaxAmount: '0',
      txnTaxAmount: '0',
      taxRate: 0,
      purchasingTaxDetail: { key: '73' },
    },
  ]

  const sharedLineDimensions = {
    dimensions: {
      location: { id: entityId },
      vendor: { id: 'V00674' },
    },
    memo: referenceNumber,
    hasForm1099: 'false',
    project: { isBillable: false },
    taxEntries: sharedTaxEntry,
  }

  const body = {
    billNumber: fields.invoiceNumber || `Bill - ${manifest}`,
    vendor: { id: 'V00674' },
    referenceNumber,
    description: referenceNumber,
    createdDate: billDate,
    postingDate: billDate,
    dueDate,
    paymentPriority: 'normal',
    isOnHold: false,
    currency: {
      baseCurrency: 'CAD',
      txnCurrency: 'CAD',
      exchangeRate: {
        date: billDate,
        typeId: 'Intacct Daily Rate',
        rate: 1.0,
      },
    },
    attachment: { key: attachmentKey },
    isTaxInclusive: false,
    taxSolution: { key: '3' },
    state: 'draft',
    lines: [
      {
        ...sharedLineDimensions,
        glAccount: { id: '50100' },
        txnAmount: productLineAmount.toFixed(2),
        totalTxnAmount: productLineAmount.toFixed(2),
      },
      {
        ...sharedLineDimensions,
        glAccount: { id: '51050' },
        txnAmount: freightLineAmount.toFixed(2),
        totalTxnAmount: freightLineAmount.toFixed(2),
      },
    ],
  }

  console.log('[sage] AP bill request body:', body)
  const res = await apiFetch('/api/sage/bill', {
    method: 'POST',
    headers: { 'X-Sage-Entity': entityId },
    body: JSON.stringify({ ...body, sageToken }),
  })

  const data: SageResult = await res.json().catch(() => null)

  if (!res.ok) {
    throw new Error(
      (data as unknown as { message?: string } | null)?.message ??
        `Sage bill creation failed (${res.status})`,
    )
  }

  console.log('[sage] Bill created successfully:', data)
  return data['ia::result'].key
}

// ─── Invoice reference ───────────────────────────────────────────────────────

/**
 * The AR invoice's reference. The BookWorks number comes first so the entry can
 * be found in Intacct from the PDF, which its own invoice number does not show.
 */
export function invoiceReference(fields: ExtractedFields, siteName: string) {
  const bolRef = `BOL#${fields.manifest ?? 'Unknown'}-${siteName}`
  const bookworksNumber = fields.invoiceNumber?.trim() ?? ''
  return {
    bolRef,
    bookworksNumber,
    referenceNumber: bookworksNumber
      ? `BW#${bookworksNumber} ${bolRef}`
      : bolRef,
  }
}

/** Throws if this BookWorks invoice already has an AR invoice in Intacct. */
export async function assertNotInvoiced(
  fields: ExtractedFields,
  siteName: string,
  sageToken: string,
  entityId: SageEntityId,
): Promise<void> {
  const { bolRef, bookworksNumber } = invoiceReference(fields, siteName)
  const params = new URLSearchParams({ reference: bolRef, bookworksNumber })
  const res = await apiFetch(`/api/sage/invoice-lookup?${params}`, {
    headers: { 'X-Sage-Token': sageToken, 'X-Sage-Entity': entityId },
  })
  if (!res.ok)
    throw new Error(
      'Could not check Intacct for an existing invoice, so nothing was created.',
    )
  const { invoice } = (await res.json()) as {
    invoice: { key: string; invoiceNumber: string; state: string } | null
  }
  if (invoice)
    throw new Error(
      `Already in Intacct as invoice ${invoice.invoiceNumber || invoice.key}${invoice.state ? ` (${invoice.state})` : ''}. Nothing was created.`,
    )
}

// ─── Step 3 ──────────────────────────────────────────────────────────────────

const CUSTOMER_ID_MAP: Record<string, string> = {
  'Nipissing Gen7 LP': 'C00139',
  'Smokeys Gen7 LP': 'C00141',
  'Bkejwanong Gen7 LP': 'C00143',
  'Freddies Gen7 LP': 'C00140',
  'Penticton Gen7 LP': 'C00142',
  'FT Frances Gen7 LP': 'C00137',
  'Oliver Gen7 LP': 'C00312',
  'Osoyoos Gen7 LP': 'C00308',
  'Charlies Gen7 LP': 'C00320',
  'Sioux Valley GasMart': 'C00368',
  'Sioux Valley Gen7': 'C00368',
  'Wavers of Brokenhead': 'C00329',
  'BON Community Store': 'C00330',
}

interface InvoiceCustomer {
  siteName: string
  customerId: string
}

export function resolveInvoiceCustomer(
  shipTo: ExtractedFields['shipTo'],
  mappings: ReadonlyArray<FuelInvoiceCustomerMapping> = [],
): InvoiceCustomer {
  const siteName = parseShipToSiteName(shipTo)
  const customerId = Object.hasOwn(CUSTOMER_ID_MAP, siteName)
    ? CUSTOMER_ID_MAP[siteName]
    : undefined
  const normalizedShipTo = normalizeShipToName(shipTo ?? '')
  const minimumLength = customerId ? normalizeShipToName(siteName).length : 0
  const matches = mappings
    .map((mapping) => ({
      ...mapping,
      normalizedName: normalizeShipToName(mapping.shipToName),
    }))
    .filter(({ normalizedName }) => {
      const next = normalizedShipTo.slice(normalizedName.length)
      return (
        normalizedName.length > 0 &&
        normalizedName.length >= minimumLength &&
        normalizedShipTo.startsWith(normalizedName) &&
        !/^[\p{L}\p{M}\p{N}_]/u.test(next)
      )
    })
    .sort((a, b) => b.normalizedName.length - a.normalizedName.length)
  const match = matches.at(0)
  if (match) {
    if (match.normalizedName.length === matches.at(1)?.normalizedName.length)
      throw new Error(`Multiple customer mappings for Ship To: "${shipTo}"`)
    return {
      siteName: cleanShipToName(match.shipToName),
      customerId: match.customerId.trim(),
    }
  }
  if (!customerId)
    throw new Error(`Unknown customer for Ship To: "${siteName}"`)
  return { siteName, customerId }
}

/**
 * Creates an accounts-receivable invoice in Sage Intacct.
 * One product line per table entry (glAccount 40010) plus one freight line (40700).
 *
 * @param fields        - Extracted PDF fields.
 * @param attachmentKey - Key returned by createAttachment (step 1).
 * @param sageToken     - Sage OAuth access token.
 * @returns             - The invoice key.
 */
export async function createInvoice(
  fields: ExtractedFields,
  attachmentKey: string,
  sageToken: string,
  {
    includeLitres = false,
    customer,
    entityId = PRODUCTION_ENTITY_ID,
    newProcess = false,
  }: {
    includeLitres?: boolean
    customer?: InvoiceCustomer
    entityId?: SageEntityId
    newProcess?: boolean
  } = {},
): Promise<string> {
  if (includeLitres) validateDeliveredLitres(fields)
  const manifest = fields.manifest ?? 'Unknown'
  const { siteName, customerId } =
    customer ?? resolveInvoiceCustomer(fields.shipTo)
  const {
    bolRef,
    bookworksNumber,
    referenceNumber: fullReference,
  } = invoiceReference(fields, siteName)
  // The new process puts only the BookWorks number in the reference field; the
  // description keeps the BOL details.
  const referenceNumber =
    newProcess && bookworksNumber ? bookworksNumber : fullReference
  const invoiceDate = toISODate(fields.billDate)
  const termDays = parseDueDays(fields.terms)
  const dueDate = addDays(invoiceDate, termDays)

  const invoiceTaxEntry = [
    {
      baseTaxAmount: '0',
      txnTaxAmount: '0',
      taxRate: 0,
      orderEntryTaxDetail: { key: '74' },
    },
  ]

  const sharedLineFields = {
    dimensions: {
      location: { id: entityId },
      customer: { id: customerId },
    },
    taxEntries: invoiceTaxEntry,
  }

  // One product line per table entry, immediately followed by one line per
  // non-zero tax amount on that entry — Sage prints each as its own line
  // item on the invoice, it isn't folded into the product's amount.
  const entryLines = fields.tableEntries.flatMap((entry) => {
    const lines = [
      {
        ...sharedLineFields,
        txnAmount: parseCurrency(entry.productTotal).toFixed(2),
        glAccount: { id: '40010' },
        memo: entry.description || entry.product,
        ...(includeLitres
          ? { 'nsp::FUEL_LITRES': deliveredLitres(entry) }
          : {}),
      },
    ]

    for (const [name, total] of [
      [entry.federalTaxName, entry.federalTaxTotal],
      [entry.provincialTaxName, entry.provincialTaxTotal],
    ] as const) {
      const amount = parseCurrency(total)
      if (amount > 0) {
        lines.push({
          ...sharedLineFields,
          txnAmount: amount.toFixed(2),
          glAccount: { id: '40010' },
          memo: `${name || 'Tax'} on ${bolRef}`,
        })
      }
    }

    return lines
  })

  // Freight line
  const freightAmount =
    parseCurrency(fields.freightTotal) + parseCurrency(fields.surcharges)
  const freightLine = {
    ...sharedLineFields,
    txnAmount: freightAmount.toFixed(2),
    glAccount: { id: '40700' },
    memo: `Total Freight Charges on ${bolRef}`,
  }

  // Production numbers AR invoices itself. The test entity rejects one without
  // a number; the time suffix keeps it unique if a draft is deleted and redone.
  const testNumber =
    entityId === 'T010'
      ? `TEST-${fields.invoiceNumber || manifest}-${Date.now().toString(36)}`
      : null

  const body = {
    ...(testNumber ? { invoiceNumber: testNumber } : {}),
    customer: { id: customerId },
    referenceNumber,
    description: fullReference,
    term: { id: '5 Days' },
    invoiceDate,
    dueDate,
    currency: {
      txnCurrency: 'CAD',
      exchangeRate: {
        date: dueDate,
        typeId: 'Intacct Daily Rate',
        rate: 0.05112,
      },
    },
    attachment: { key: attachmentKey },
    state: 'draft',
    lines: [...entryLines, freightLine],
  }

  console.log('[sage] AR invoice request body:', body)
  const res = await apiFetch('/api/sage/invoice', {
    method: 'POST',
    headers: { 'X-Sage-Entity': entityId },
    body: JSON.stringify({ ...body, sageToken }),
  })

  const data: SageResult = await res.json().catch(() => null)

  if (!res.ok) {
    throw new Error(
      (data as unknown as { message?: string } | null)?.message ??
        `Sage invoice creation failed (${res.status})`,
    )
  }

  console.log('[sage] Invoice created successfully:', data)
  return data['ia::result'].key
}
