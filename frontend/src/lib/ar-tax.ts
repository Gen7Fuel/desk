// GST / HST / PST on the Gen7 LP -> customer AR invoice. The station -> Gen7 LP
// invoice and the AP bills stay exempt.
//
// Sale amounts already include tax, so each line is split into a net amount and
// its tax, and the invoice total does not change.

// First week (by its Monday) that is taxed. Earlier weeks were billed exempt.
export const TAX_START_DATE = '2026-12-28'

// Intacct sales tax detail keys (GET /objects/tax/tax-detail). All post to
// GL 20300. The two PST details must be active in Intacct before use.
const TAX_DETAILS = {
  exempt: { key: '74', label: 'Exempt', percent: 0 },
  hst: { key: '23', label: 'HST', percent: 13 },
  gst: { key: '21', label: 'GST', percent: 5 },
  bcPst: { key: '2', label: 'PST', percent: 7 },
  mbRst: { key: '6', label: 'RST', percent: 7 },
} as const

type TaxDetail = (typeof TAX_DETAILS)[keyof typeof TAX_DETAILS]

export type PurchaseType = 'fuel' | 'non-fuel'

export interface TaxableSale {
  amount: number
  station?: string
  purchaseType?: PurchaseType
}

export interface TaxContext {
  weekStartDate: string
  // The Intacct customer's "FN" flag.
  isFirstNations: boolean
  // Station name -> province, from Hub locations.
  provinces: Map<string, string>
}

export interface TaxPart {
  key: string
  label: string
  percent: number
  amount: number
}

export interface SaleTax {
  net: number
  taxes: Array<TaxPart>
}

function detailsFor(sale: TaxableSale, context: TaxContext): Array<TaxDetail> {
  if (context.weekStartDate < TAX_START_DATE || context.isFirstNations) {
    return [TAX_DETAILS.exempt]
  }

  // The province is the one the sale happened in, not the customer's.
  const station = sale.station
  if (!station) throw new Error('A sale has no station, so it cannot be taxed.')
  const province = context.provinces.get(station)

  if (province === 'Ontario') return [TAX_DETAILS.hst]

  if (province === 'British Columbia' || province === 'Manitoba') {
    if (sale.purchaseType === 'fuel') return [TAX_DETAILS.gst]
    if (sale.purchaseType === 'non-fuel') {
      return [
        TAX_DETAILS.gst,
        province === 'Manitoba' ? TAX_DETAILS.mbRst : TAX_DETAILS.bcPst,
      ]
    }
    throw new Error(
      `A sale at ${station} does not say whether it is fuel or non-fuel.`,
    )
  }

  throw new Error(`No tax rule for station "${station}".`)
}

export function splitSaleTax(sale: TaxableSale, context: TaxContext): SaleTax {
  const details = detailsFor(sale, context)
  const gross = Math.round((Number(sale.amount) || 0) * 100)
  const totalPercent = details.reduce((sum, d) => sum + d.percent, 0)
  const net = Math.round((gross * 100) / (100 + totalPercent))

  // The last tax takes what is left, so net + taxes is always the sale amount.
  let remaining = gross - net
  const taxes = details.map((detail, i) => {
    const cents =
      i === details.length - 1
        ? remaining
        : Math.round((net * detail.percent) / 100)
    remaining -= cents
    return { ...detail, amount: cents / 100 }
  })

  return { net: net / 100, taxes }
}

export function toSageTaxEntries(taxes: Array<TaxPart>) {
  return taxes.map((tax) => ({
    baseTaxAmount: tax.amount.toFixed(2),
    txnTaxAmount: tax.amount.toFixed(2),
    taxRate: tax.percent,
    orderEntryTaxDetail: { key: tax.key },
  }))
}

// Totals per tax across a whole invoice, leaving out the exempt detail.
export function totalTaxes(lines: Array<SaleTax>): Array<TaxPart> {
  const totals = new Map<string, TaxPart>()
  lines.forEach((line) =>
    line.taxes
      .filter((tax) => tax.percent > 0)
      .forEach((tax) => {
        const soFar = totals.get(tax.key)?.amount ?? 0
        totals.set(tax.key, {
          ...tax,
          amount: Math.round((soFar + tax.amount) * 100) / 100,
        })
      }),
  )
  return Array.from(totals.values())
}
