import { describe, expect, it } from 'vitest'
import { existingCardChanges } from './fleet-card-import'

const row = {
  fleetCardNumber: '7776890000000832',
  customerName: 'Acme Paving',
  site: '',
  driverName: '',
  numberPlate: 'ABCD123',
  vehicleMakeModel: '  ',
  notes: '',
  status: 'active' as const,
}

describe('existingCardChanges', () => {
  it('sends only cells with a value', () => {
    expect(existingCardChanges(row)).toEqual({
      customerName: 'Acme Paving',
      numberPlate: 'ABCD123',
    })
  })

  it('never sends the status or the card number', () => {
    const changes = existingCardChanges({ ...row, driverName: 'Pat' })
    expect(changes).not.toHaveProperty('status')
    expect(changes).not.toHaveProperty('fleetCardNumber')
  })
})
