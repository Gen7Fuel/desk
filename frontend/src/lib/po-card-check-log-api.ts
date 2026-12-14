import { getExternalToken } from './permissions'

export const poCardCheckStatuses = {
  inactive: 'Inactive',
  cancelled: 'Cancelled',
  lost: 'Lost',
  stolen: 'Stolen',
  not_found: 'Not found',
  unknown: 'Unknown',
} as const

export interface PoCardCheckEvent {
  id: string
  site: string
  checkedAt: string
  cardLast4: string
  status: string
  hubAccount?: string | null
  fleetCustomerName?: string | null
  notificationStatus: string
}

interface PoCardCheckLogPage {
  events: Array<PoCardCheckEvent>
  sites: Array<string>
  nextCursor: string | null
}

interface PoCardCheckLogFilters {
  site: string
  status: string
  from: string
  to: string
}

function firstInstantOfDay(date: string, dayOffset = 0): string {
  const localMidnight = new Date(`${date}T00:00:00`)
  localMidnight.setDate(localMidnight.getDate() + dayOffset)
  return localMidnight.toISOString()
}

function isPoCardCheckEvent(value: unknown): value is PoCardCheckEvent {
  if (!value || typeof value !== 'object') return false
  const event = value as Record<string, unknown>
  return (
    typeof event.id === 'string' &&
    typeof event.site === 'string' &&
    typeof event.checkedAt === 'string' &&
    Number.isFinite(Date.parse(event.checkedAt)) &&
    typeof event.cardLast4 === 'string' &&
    /^\d{4}$/.test(event.cardLast4) &&
    typeof event.status === 'string' &&
    (event.hubAccount == null || typeof event.hubAccount === 'string') &&
    (event.fleetCustomerName == null ||
      typeof event.fleetCustomerName === 'string') &&
    typeof event.notificationStatus === 'string'
  )
}

export async function readPoCardCheckLog(
  filters: PoCardCheckLogFilters,
  cursor: string | null,
  signal?: AbortSignal,
): Promise<PoCardCheckLogPage> {
  const token = getExternalToken()
  const sessionError = 'Your Hub session has expired. Sign in to Desk again.'
  if (!token) throw new Error(sessionError)

  const url = new URL(
    'https://app.gen7fuel.com/api/purchase-orders/fleet-card-check-log',
  )
  if (filters.site) url.searchParams.set('site', filters.site)
  if (filters.status) url.searchParams.set('status', filters.status)
  if (filters.from)
    url.searchParams.set('from', firstInstantOfDay(filters.from))
  if (filters.to) url.searchParams.set('to', firstInstantOfDay(filters.to, 1))
  if (cursor) url.searchParams.set('cursor', cursor)

  let response: Response
  try {
    response = await fetch(url, {
      cache: 'no-store',
      headers: { Authorization: `Bearer ${token}` },
      signal,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new Error('Could not reach The Hub to load the card check log.')
  }
  if (response.status === 401) throw new Error(sessionError)
  if (response.status === 403)
    throw new Error(
      'The Hub denied access to this card check log or site. Ask your administrator to review your access.',
    )
  if (!response.ok)
    throw new Error('The Hub could not load the card check log.')

  const page = (await response.json()) as Partial<PoCardCheckLogPage> | null
  if (
    !page ||
    !Array.isArray(page.events) ||
    !page.events.every(isPoCardCheckEvent) ||
    !Array.isArray(page.sites) ||
    !page.sites.every((site) => typeof site === 'string') ||
    (page.nextCursor !== null && typeof page.nextCursor !== 'string')
  ) {
    throw new Error('The Hub returned an invalid card check log.')
  }
  return {
    events: page.events,
    sites: page.sites,
    nextCursor: page.nextCursor,
  }
}
