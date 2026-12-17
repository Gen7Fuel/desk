import { getTokenPayload } from './permissions'

const HUB = 'https://app.gen7fuel.com'

function getExternalToken(): string {
  const payload = getTokenPayload() as { externalToken?: string } | null
  return payload?.externalToken ?? ''
}

async function hubFetch(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${getExternalToken()}`,
    ...(init.body instanceof FormData
      ? {}
      : { 'Content-Type': 'application/json' }),
    ...(init.headers as Record<string, string> | undefined),
  }
  return fetch(HUB + path, { ...init, headers })
}

export interface FleetCard {
  _id: string
  fleetCardNumber: string
  customerName: string
  driverName: string
  vehicleMakeModel: string
  numberPlate: string
  status: 'active' | 'inactive' | 'lost' | 'stolen' | 'cancelled'
  notes: string
  site: string
  customerId?: string
  customerEmail?: string
}

export type FleetCardStatus = FleetCard['status']

export const FLEET_CARD_STATUSES: Array<FleetCardStatus> = [
  'active',
  'inactive',
  'lost',
  'stolen',
  'cancelled',
]

export function formatCardNumber(raw: string): string {
  return raw.replace(/(\d{4})(?=\d)/g, '$1 ')
}

export async function getFleetCards(): Promise<Array<FleetCard>> {
  const res = await hubFetch('/api/fleet')
  if (!res.ok) throw new Error('Failed to fetch fleet cards')
  return res.json()
}

export async function createFleetCard(
  data: Omit<FleetCard, '_id' | 'customerId' | 'customerEmail'>,
): Promise<FleetCard> {
  const res = await hubFetch('/api/fleet', {
    method: 'POST',
    body: JSON.stringify(data),
  })
  const body = await res.json()
  if (!res.ok)
    throw new Error(
      (body as { message?: string }).message ?? 'Failed to create fleet card',
    )
  return body
}

export async function updateFleetCard(
  id: string,
  data: Partial<Omit<FleetCard, '_id' | 'customerId' | 'customerEmail'>>,
): Promise<FleetCard> {
  const res = await hubFetch(`/api/fleet/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  })
  const body = await res.json()
  if (!res.ok)
    throw new Error(
      (body as { message?: string }).message ?? 'Failed to update fleet card',
    )
  return body
}

export interface GvmSyncStatus {
  jobId: string
  state: string
  summary: {
    created: number
    updated: number
    removed?: number
    gvmCards: number
    review: number
  } | null
  error: string | null
}

// Starts the Hub job that syncs fleet cards from GVM. A run already in progress is followed instead.
export async function startGvmSync(): Promise<string> {
  const res = await hubFetch('/api/gvm-cards/sync', { method: 'POST' })
  const body = (await res.json().catch(() => ({}))) as {
    jobId?: string
    message?: string
  }
  if ((res.ok || res.status === 409) && body.jobId) return body.jobId
  throw new Error(body.message ?? 'Failed to start the GVM sync')
}

export async function getGvmSync(jobId: string): Promise<GvmSyncStatus> {
  const res = await hubFetch(`/api/gvm-cards/sync/${encodeURIComponent(jobId)}`)
  if (!res.ok) throw new Error('Failed to read the GVM sync')
  return res.json()
}

export type GvmCardStatus = 'active' | 'inactive'

export interface GvmCardStatusChange {
  requestId: string
  requestedStatus: GvmCardStatus
  state: 'queued' | 'running' | 'verified' | 'needs_verification' | 'failed'
  requestedAt: string
  verifiedAt?: string
  observedStatus?: GvmCardStatus
  message?: string
}

async function readGvmCardStatusResponse(
  response: Response,
): Promise<GvmCardStatusChange | null> {
  if (response.status === 401 || response.status === 403) {
    throw new Error('TheHub denied access to GVM card status.')
  }
  if (response.status === 409) {
    throw new Error('The card status request changed. Check the latest result.')
  }
  if (!response.ok) throw new Error('Could not complete the GVM status request.')
  const body: { change: GvmCardStatusChange | null } = await response.json()
  return body.change
}

function gvmCardStatusPath(id: string) {
  return `/api/gvm-cards/${encodeURIComponent(id)}/status`
}

export async function getGvmCardStatus(id: string) {
  return readGvmCardStatusResponse(
    await hubFetch(gvmCardStatusPath(id), { cache: 'no-store' }),
  )
}

export async function changeGvmCardStatus(id: string, status: GvmCardStatus) {
  return readGvmCardStatusResponse(
    await hubFetch(gvmCardStatusPath(id), {
      method: 'POST',
      body: JSON.stringify({ status }),
    }),
  )
}

export async function verifyGvmCardStatus(id: string) {
  return readGvmCardStatusResponse(
    await hubFetch(`${gvmCardStatusPath(id)}/verify`, { method: 'POST' }),
  )
}

export async function getHubLocations(): Promise<
  Array<{ stationName: string; site?: string }>
> {
  const res = await hubFetch('/api/locations')
  if (!res.ok) throw new Error('Failed to fetch locations')
  return res.json()
}

export async function deleteFleetCard(id: string): Promise<void> {
  const res = await hubFetch(`/api/fleet/${id}`, { method: 'DELETE' })
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error(
      (body as { message?: string }).message ?? 'Failed to delete fleet card',
    )
  }
}
