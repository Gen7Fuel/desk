import { describe, expect, it } from 'vitest'
import { splitSaleTax, toSageTaxEntries, totalTaxes } from './ar-tax'
import type { TaxContext } from './ar-tax'

const context: TaxContext = {
  weekStartDate: '2027-01-04',
  isFirstNations: false,
  provinces: new Map([
    ['Rankin', 'Ontario'],
    ['Charlies', 'British Columbia'],
    ['Sioux Valley', 'Manitoba'],
  ]),
}

const summary = (station: string, amount: number, type = 'fuel' as const) => {
  const { net, taxes } = splitSaleTax(
    { station, amount, purchaseType: type },
    context,
  )
  return { net, taxes: taxes.map((t) => [t.key, t.amount]) }
}

describe('splitSaleTax', () => {
  it('takes HST out of an Ontario sale', () => {
    expect(summary('Rankin', 113)).toEqual({ net: 100, taxes: [['23', 13]] })
  })

  it('takes only GST out of fuel in BC and Manitoba', () => {
    expect(summary('Charlies', 113)).toEqual({
      net: 107.62,
      taxes: [['21', 5.38]],
    })
    expect(summary('Sioux Valley', 105)).toEqual({
      net: 100,
      taxes: [['21', 5]],
    })
  })

  it('adds the provincial tax to non-fuel sales in BC and Manitoba', () => {
    const sale = { amount: 112, purchaseType: 'non-fuel' as const }
    expect(
      splitSaleTax({ ...sale, station: 'Charlies' }, context).taxes,
    ).toMatchObject([
      { key: '21', amount: 5 },
      { key: '2', amount: 7 },
    ])
    expect(
      splitSaleTax({ ...sale, station: 'Sioux Valley' }, context).taxes,
    ).toMatchObject([
      { key: '21', amount: 5 },
      { key: '6', amount: 7 },
    ])
  })

  it('charges Ontario non-fuel sales HST only', () => {
    const { taxes } = splitSaleTax(
      { station: 'Rankin', amount: 113, purchaseType: 'non-fuel' },
      context,
    )
    expect(taxes).toMatchObject([{ key: '23', amount: 13 }])
  })

  it('exempts First Nations customers everywhere', () => {
    for (const station of ['Rankin', 'Charlies', 'Sioux Valley']) {
      expect(
        splitSaleTax(
          { station, amount: 113, purchaseType: 'non-fuel' },
          { ...context, isFirstNations: true },
        ),
      ).toMatchObject({ net: 113, taxes: [{ key: '74', amount: 0 }] })
    }
  })

  it('leaves weeks before 28 December 2026 exempt', () => {
    expect(
      splitSaleTax(
        { station: 'Rankin', amount: 113 },
        { ...context, weekStartDate: '2026-12-21' },
      ),
    ).toMatchObject({ net: 113, taxes: [{ key: '74' }] })
  })

  it('never changes the sale total', () => {
    for (let cents = -500; cents <= 5000; cents++) {
      for (const station of ['Rankin', 'Charlies']) {
        const { net, taxes } = splitSaleTax(
          { station, amount: cents / 100, purchaseType: 'non-fuel' },
          context,
        )
        const total = taxes.reduce((sum, t) => sum + t.amount, net)
        expect(Math.round(total * 100)).toBe(cents)
      }
    }
  })

  it('refuses to guess when the station or sale type is unknown', () => {
    expect(() => splitSaleTax({ amount: 1 }, context)).toThrow('no station')
    expect(() =>
      splitSaleTax({ amount: 1, station: 'Elsewhere' }, context),
    ).toThrow('No tax rule')
    expect(() =>
      splitSaleTax({ amount: 1, station: 'Charlies' }, context),
    ).toThrow('fuel or non-fuel')
  })
})

describe('invoice totals', () => {
  it('sends the tax amounts to Intacct and adds them up per tax', () => {
    const lines = [113, 226].map((amount) =>
      splitSaleTax({ station: 'Rankin', amount }, context),
    )
    expect(toSageTaxEntries(lines[0].taxes)).toEqual([
      {
        baseTaxAmount: '13.00',
        txnTaxAmount: '13.00',
        taxRate: 13,
        orderEntryTaxDetail: { key: '23' },
      },
    ])
    expect(totalTaxes(lines)).toMatchObject([{ label: 'HST', amount: 39 }])
  })
})
