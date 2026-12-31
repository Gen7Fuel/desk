import { describe, expect, it } from 'vitest'
import { buildResolver } from './ar-customer-link'

const customers = [
  { id: 'C00032', name: 'GPMC Management' },
  { id: 'C00132', name: 'Tom Veert Contracting' },
  { id: 'C00165', name: 'Our Glass & Aluminium Ltd.' },
  { id: 'C00345', name: 'Band Departments: Medical' },
  { id: 'C00346', name: 'Band Departments: Housing' },
]
const link = (name: string, sageCustomerId: string, csoCustomerId = '') => ({
  _id: name,
  name,
  sageCustomerId,
  csoCustomerId,
})

describe('buildResolver', () => {
  it('matches exact names, ignoring case, spacing and HTML escaping', () => {
    const resolve = buildResolver(customers, [], [])
    expect(resolve('our glass  &amp; aluminium ltd.', 'PO')).toBe('C00165')
    expect(resolve('GPMC Account', 'PO')).toBeNull()
    expect(resolve('', 'PO')).toBeNull()
    expect(resolve(null, 'PO')).toBeNull()
  })

  it('matches a cut-off card name only when one customer fits', () => {
    const resolve = buildResolver(customers, [], [])
    expect(resolve('000432 Tom Veert Con', 'Kardpoll')).toBe('C00132')
    expect(resolve('Tom Veert Con', 'PO')).toBeNull()
    expect(resolve('000001 Band Departments', 'Kardpoll')).toBeNull()
  })

  it('uses a saved link for a name that matches nothing', () => {
    const resolve = buildResolver(
      customers,
      [link('GPMC Account', 'C00032')],
      [],
    )
    expect(resolve('GPMC Account', 'PO')).toBe('C00032')
  })

  it('keeps the link after the CStoreOffice record is renamed', () => {
    const resolve = buildResolver(
      customers,
      [link('Band Departments: Medical', 'C00345', '501')],
      [{ customerId: '501', name: 'Medical - Band' }],
    )
    expect(resolve('Medical - Band', 'PO')).toBe('C00345')
    // Sales recorded before the rename still carry the old name.
    expect(resolve('Band Departments: Medical', 'PO')).toBe('C00345')
    expect(resolve('000001 Medical - Band', 'Kardpoll')).toBe('C00345')
  })

  it('matches a card name cut short from a renamed customer', () => {
    const hub = [
      { customerId: '501', name: 'Medical Centre - Band' },
      { customerId: '502', name: 'Medical Supply - Band' },
    ]
    const resolve = buildResolver(
      customers,
      [link('Old A', 'C00345', '501'), link('Old B', 'C00346', '502')],
      hub,
    )
    expect(resolve('000001 Medical Centre', 'Kardpoll')).toBe('C00345')
    expect(resolve('000002 Medical', 'Kardpoll')).toBeNull()
    expect(resolve('Medical Centre', 'PO')).toBeNull()
  })

  it('lets a link saved for a name win over one carried by a rename', () => {
    const resolve = buildResolver(
      customers,
      [link('Old name', 'C00345', '501'), link('New name', 'C00346')],
      [{ customerId: '501', name: 'New name' }],
    )
    expect(resolve('New name', 'PO')).toBe('C00346')
  })

  it('asks again when the linked customer no longer exists', () => {
    const resolve = buildResolver(
      customers,
      [link('GPMC Account', 'C99999')],
      [],
    )
    expect(resolve('GPMC Account', 'PO')).toBeNull()
  })
})
