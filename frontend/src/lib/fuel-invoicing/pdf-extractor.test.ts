import { describe, expect, it, vi } from 'vitest'
import { validateDeliveredLitres } from './litres'
import { extractFieldsFromRects } from './pdf-extractor'

const { getDocument } = vi.hoisted(() => ({ getDocument: vi.fn() }))

vi.mock('pdfjs-dist/legacy/build/pdf', () => ({
  getDocument,
  GlobalWorkerOptions: {},
}))

function item(str: string, x: number, y: number) {
  return { str, transform: [1, 0, 0, 1, x, y] }
}

function extract(items: Array<ReturnType<typeof item>>) {
  getDocument.mockReturnValue({
    promise: Promise.resolve({
      getPage: () => ({
        getTextContent: () => ({ items }),
      }),
    }),
  })
  return extractFieldsFromRects(new File(['invoice'], 'invoice.pdf'))
}

describe('PDF product rows', () => {
  it('skips a blank PREM label between products and preserves taxes and totals', async () => {
    const fields = await extract([
      item('87', 25, 450),
      item('Regular', 190, 450),
      item('1000.25', 350, 450),
      item('900.00', 550, 450),
      item('Federal Gas Tax', 120, 434),
      item('100.00', 550, 434),
      item('  PrEm  ', 25, 419),
      item('D', 25, 396),
      item('Diesel', 190, 396),
      item('250.50', 350, 396),
      item('300.00', 550, 396),
      item('Provincial Diesel Tax', 120, 380),
      item('50.00', 550, 380),
      item('1,200.00', 530, 110),
      item('150.00', 530, 50),
      item('1,350.00', 530, 35),
    ])

    expect(fields.tableEntries).toMatchObject([
      { product: '87', qtyNet: '1000.25', federalTaxTotal: '100.00' },
      { product: 'D', qtyNet: '250.50', provincialTaxTotal: '50.00' },
    ])
    expect(fields).toMatchObject({
      productTotal: '1,200.00',
      taxFeeTotal: '150.00',
      totalInvoiceToRemit: '1,350.00',
    })
    expect(() => validateDeliveredLitres(fields)).not.toThrow()
  })

  it('skips a PREM label with explicitly zero charges', async () => {
    const fields = await extract([
      item('PREM', 25, 420),
      item('$0.00', 550, 420),
      item('0.00', 470, 420),
      item('Federal Gas Tax', 120, 410),
      item('0', 550, 410),
    ])

    expect(fields.tableEntries).toEqual([])
  })

  it('skips freight-only product labels and preserves invoice freight and taxes', async () => {
    const fields = await extract([
      item('ULSDD', 26, 483),
      item('Dyed Diesel', 181, 484),
      item('1000.25', 364, 482),
      item('900.00', 562, 482),
      item('DYED', 21, 461),
      item('10.25', 479, 460),
      item('ULSD', 26, 442),
      item('500.50', 364, 441),
      item('450.00', 559, 441),
      item('Federal Diesel Tax', 131, 419),
      item('25.00', 555, 418),
      item('Diesel #1', 21, 407),
      item('20.50', 479, 406),
      item('E15', 26, 388),
      item('250.25', 360, 387),
      item('300.00', 559, 387),
      item('1,000.25', 473, 352),
      item('Freight Total :', 456, 98),
      item('1,031.00', 547, 97),
      item('Surcharges :', 457, 84),
      item('50.00', 554, 84),
    ])

    expect(fields.tableEntries).toMatchObject([
      { product: 'ULSDD', qtyNet: '1000.25', productTotal: '900.00' },
      { product: 'ULSD', qtyNet: '500.50', federalTaxTotal: '25.00' },
      { product: 'E15', qtyNet: '250.25', totalFreight: '1,000.25' },
    ])
    expect(fields).toMatchObject({
      freightTotal: '1,031.00',
      surcharges: '50.00',
    })
    expect(() => validateDeliveredLitres(fields)).not.toThrow()
  })

  it('keeps a freight-only label when the freight footer is missing its amount', async () => {
    const fields = await extract([
      item('DYED', 21, 461),
      item('10.25', 479, 460),
      item('Freight Total :', 456, 97),
      item('Surcharges :', 457, 84),
      item('10.25', 554, 84),
    ])

    expect(fields.tableEntries).toMatchObject([
      { product: 'DYED', totalFreight: '10.25' },
    ])
  })

  it.each(['0.00', '10.24'])(
    'keeps a freight-only label when its charges do not reconcile to %s',
    async (footer) => {
      const fields = await extract([
        item('DYED', 21, 461),
        item('10.25', 479, 460),
        item('Freight Total :', 456, 97),
        item(footer, 547, 97),
      ])

      expect(fields.tableEntries).toMatchObject([
        { product: 'DYED', totalFreight: '10.25' },
      ])
    },
  )

  it.each([
    ['unreadable freight', item('?', 479, 460)],
    ['a freight continuation', item('10.25', 479, 440)],
  ])('keeps a product label with %s', async (_, freight) => {
    const fields = await extract([
      item('DYED', 21, 461),
      freight,
      item('Freight Total :', 456, 97),
      item('10.25', 547, 97),
    ])

    expect(fields.tableEntries).toMatchObject([{ product: 'DYED' }])
  })

  it.each([
    ['ordered quantity', [item('100', 300, 420)]],
    ['explicit zero delivered quantity', [item('0', 350, 420)]],
    ['product charge', [item('25.00', 550, 420)]],
    ['freight credit', [item('-5.00', 470, 420)]],
    ['unreadable charge', [item('?', 550, 420)]],
  ])('keeps a PREM row with %s', async (_, charges) => {
    const fields = await extract([item('PREM', 25, 420), ...charges])

    expect(fields.tableEntries.map((entry) => entry.product)).toEqual(['PREM'])
  })

  it('keeps a billable PREM product and its delivered quantity', async () => {
    const fields = await extract([
      item('PREM', 25, 420),
      item('120.125', 350, 420),
      item('160.00', 550, 420),
    ])

    expect(fields.tableEntries).toMatchObject([
      { product: 'PREM', qtyNet: '120.125', productTotal: '160.00' },
    ])
    expect(() => validateDeliveredLitres(fields)).not.toThrow()
  })

  it('retains a tax continuation in a PREM block and validates its quantity', async () => {
    const fields = await extract([
      item('87', 25, 450),
      item('100', 350, 450),
      item('PREM', 25, 420),
      item('Federal Gas Tax', 120, 408),
      item('5.00', 550, 408),
    ])

    expect(fields.tableEntries).toMatchObject([
      { product: '87', federalTaxTotal: '' },
      { product: 'PREM', federalTaxTotal: '5.00' },
    ])
    expect(() => validateDeliveredLitres(fields)).toThrow(
      /Invalid Qty Delivered for PREM/,
    )
  })

  it('continues to validate quantities for other product codes', async () => {
    const fields = await extract([
      item('PREM91', 25, 420),
      item('?', 350, 420),
    ])

    expect(() => validateDeliveredLitres(fields)).toThrow(
      /Invalid Qty Delivered for PREM91/,
    )
  })
})
