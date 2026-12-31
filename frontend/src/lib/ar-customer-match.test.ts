import { describe, expect, it } from 'vitest'
import { matchesKardpollCustomer } from './ar-customer-match'

const clean = 'Always Moving Logistics Forward Inc.'
const variants = [
  ['double space', 'Always Moving Logistics Forward  Inc.'],
  ['non-breaking space', 'Always Moving Logistics Forward Inc.'],
  ['tab', 'Always Moving Logistics Forward\tInc.'],
  ['outer space and case', '  ALWAYS  moving Logistics Forward Inc. '],
]

describe('matchesKardpollCustomer', () => {
  it.each(variants)('matches with %s in the Sage name', (_, name) => {
    expect(matchesKardpollCustomer(`000393 ${clean}`, name)).toBe(true)
  })

  it('matches a truncated Kardpoll name containing a double space', () => {
    expect(matchesKardpollCustomer('000393 Always  Moving Logis', clean)).toBe(
      true,
    )
  })

  it('does not match a different customer or an empty name', () => {
    expect(matchesKardpollCustomer('000325 GMR Construct', clean)).toBe(false)
    expect(matchesKardpollCustomer('000393 ', clean)).toBe(false)
  })
})
