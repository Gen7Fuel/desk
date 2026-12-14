import { getExternalToken } from '../permissions'

export interface FuelInvoiceCustomerMapping {
  shipToName: string
  customerId: string
}

function isMapping(value: unknown): value is FuelInvoiceCustomerMapping {
  return (
    !!value &&
    typeof value === 'object' &&
    'shipToName' in value &&
    typeof value.shipToName === 'string' &&
    value.shipToName.trim().length > 0 &&
    'customerId' in value &&
    typeof value.customerId === 'string' &&
    value.customerId.trim().length > 0
  )
}

export async function fetchFuelInvoiceCustomerMappings(): Promise<
  Array<FuelInvoiceCustomerMapping>
> {
  const token = getExternalToken()
  const accessError =
    'Desk could not access fuel invoice customer mappings in The Hub. Check your Hub access and sign in to Desk again.'
  const loadError =
    'Could not load fuel invoice customer mappings from The Hub.'
  if (!token) throw new Error(accessError)

  const response = await fetch(
    'https://app.gen7fuel.com/api/locations/fuel-invoice-customers',
    { cache: 'no-store', headers: { Authorization: `Bearer ${token}` } },
  ).catch(() => null)
  if (response?.status === 401 || response?.status === 403)
    throw new Error(accessError)
  if (!response?.ok) throw new Error(loadError)

  const body: unknown = await response.json().catch(() => null)
  if (
    !body ||
    typeof body !== 'object' ||
    !('mappings' in body) ||
    !Array.isArray(body.mappings) ||
    !body.mappings.every(isMapping)
  ) {
    throw new Error(loadError)
  }
  return body.mappings
}
