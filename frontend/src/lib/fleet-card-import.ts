import type { FleetCard } from './fleet-card-api'

type ImportRow = Omit<FleetCard, '_id' | 'customerId' | 'customerEmail'>

/**
 * What an imported row may change on a card that already exists: only the cells that have a value, and never the
 * status, so an import cannot reactivate a cancelled, lost or stolen card or erase saved details with blank cells.
 */
export function existingCardChanges(row: ImportRow): Partial<ImportRow> {
  const changes: Partial<ImportRow> = {}
  for (const key of [
    'customerName',
    'site',
    'driverName',
    'numberPlate',
    'vehicleMakeModel',
    'notes',
  ] as const) {
    if (row[key].trim()) changes[key] = row[key]
  }
  return changes
}
