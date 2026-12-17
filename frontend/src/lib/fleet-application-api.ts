import { apiFetch } from './api'

export type FleetApplicationStatus = 'new' | 'approved' | 'rejected'

export interface FleetApplication {
  _id: string
  receivedAt: string
  name: string
  email: string
  phone: string
  companyName: string
  firstNations: boolean | null
  bandNumber: string
  vehicles: number | null
  vehiclesRaw: string
  mainStation: string
  extraFields: Array<{ label: string; value: string }>
  warnings: Array<string>
  status: FleetApplicationStatus
  notes: string
  reviewedBy: string
  reviewedAt: string | null
}

export const FLEET_APPLICATION_STATUS_LABELS: Record<
  FleetApplicationStatus,
  string
> = {
  new: 'New',
  approved: 'Approved',
  rejected: 'Rejected',
}

export async function getFleetApplications(): Promise<
  Array<FleetApplication>
> {
  const res = await apiFetch('/api/fleet-applications')
  if (!res.ok) throw new Error('Failed to load fleet applications')
  return res.json()
}

export async function updateFleetApplication(
  id: string,
  data: { status?: FleetApplicationStatus; notes?: string },
): Promise<FleetApplication> {
  const res = await apiFetch(`/api/fleet-applications/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(data),
  })
  const body = await res.json()
  if (!res.ok) {
    throw new Error(
      (body as { error?: string }).error ?? 'Failed to update application',
    )
  }
  return body
}

export function firstNationsText(app: FleetApplication): string {
  if (app.firstNations === null) return '—'
  if (!app.firstNations) return 'No'
  return app.bandNumber ? `Yes, Band ${app.bandNumber}` : 'Yes'
}

export interface MailboxStatus {
  configured: boolean
  lastCheckedAt: string | null
  ok: boolean | null
  created: number
  duplicate: number
  ignored: number
  error: string
}

export async function getMailboxStatus(): Promise<MailboxStatus> {
  const res = await apiFetch('/api/fleet-applications/mailbox-status')
  if (!res.ok) throw new Error('Failed to load mailbox status')
  return res.json()
}
