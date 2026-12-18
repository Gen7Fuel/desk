import { apiFetch } from './api'

export type FleetApplicationStatus =
  | 'new'
  | 'extended'
  | 'approved'
  | 'declined'
  // Older applications recorded before decisions sent emails.
  | 'rejected'

export type FleetApplicationDecision = 'approve' | 'extend' | 'decline'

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
  sageCustomerId: string
  address: string
  province: string
  csoCustomerNumber: string
  csoCreatedAt: string | null
  // The "New Customer Account Request" email sent when the application arrives.
  welcomeEmail?: {
    state: 'none' | 'pending' | 'sending' | 'sent' | 'failed' | 'unsure'
    sentAt: string | null
    error: string
  }
  // What was typed to approve, and how far the background part has got.
  approval?: {
    station: string
    creditLimit: number | null
    gvmAccount: string
    cards: Array<{
      number: string
      driverName: string
      vehicle: string
      makeModel: string
      gvmCreatedAt: string | null
    }>
  }
  approvalProgress?: {
    state: 'idle' | 'running' | 'failed'
    step: string
    error: string
    updatedAt: string | null
  }
  emailsSent: {
    approved: string | null
    declined: string | null
    extended: string | null
  }
}

export const FLEET_APPLICATION_STATUS_LABELS: Record<
  FleetApplicationStatus,
  string
> = {
  new: 'New',
  extended: 'Extended',
  approved: 'Approved',
  declined: 'Declined',
  rejected: 'Declined',
}

export async function getFleetApplications(): Promise<Array<FleetApplication>> {
  const res = await apiFetch('/api/fleet-applications')
  if (!res.ok) throw new Error('Failed to load fleet applications')
  return res.json()
}

export async function updateFleetApplication(
  id: string,
  data: { notes: string },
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

// Takes a line off the list without sending anything.
export async function clearFleetApplication(id: string): Promise<void> {
  const res = await apiFetch(`/api/fleet-applications/${id}/clear`, {
    method: 'POST',
  })
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error(
      (body as { error?: string }).error ?? 'Failed to clear the application',
    )
  }
}

export interface ExistingSageCustomer {
  id: string
  name: string
  status: string
}

export class DecisionError extends Error {
  code?: string
  existing?: Array<ExistingSageCustomer>
  sageCustomerId?: string
}

// Names must match entries in CStoreOffice's State list.
export const PROVINCES = [
  'Alberta',
  'British Columbia',
  'Manitoba',
  'New Brunswick',
  'Newfoundland and Labrador',
  'Northwest Territories',
  'Nova Scotia',
  'Nunavut',
  'Ontario',
  'Prince Edward Island',
  'Quebec',
  'Saskatchewan',
  'Yukon',
] as const

export interface ApprovalInput {
  station: string
  creditLimit: string
  gvmAccount: string
  cards: Array<{
    ending: string
    driverName: string
    vehicle: string
    makeModel: string
  }>
}

export async function getGvmAccounts(): Promise<Array<string>> {
  const res = await apiFetch('/api/fleet-applications/gvm-accounts')
  const body = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(
      (body as { error?: string }).error ?? 'Could not load the GVM accounts',
    )
  }
  return (body as { accounts: Array<string> }).accounts
}

// No sign of life for this long means the server restarted part way through.
const STALE_MS = 5 * 60 * 1000

export function approvalState(
  app: Pick<FleetApplication, 'status' | 'approvalProgress'>,
  now = Date.now(),
): { running: boolean; text: string } | null {
  const progress = app.approvalProgress
  if (!progress || progress.state === 'idle' || app.status === 'approved')
    return null
  if (progress.state === 'failed')
    return { running: false, text: `Approval stopped: ${progress.error}` }
  if (now - new Date(progress.updatedAt ?? 0).getTime() > STALE_MS)
    return {
      running: false,
      text: 'Approval was interrupted. Press Approve to continue.',
    }
  return { running: true, text: `Approving: ${progress.step}…` }
}

export async function decideFleetApplication(
  id: string,
  decision: FleetApplicationDecision,
  options: {
    linkExisting?: boolean
    address?: string
    province?: string
    approval?: ApprovalInput
  } = {},
): Promise<FleetApplication> {
  const res = await apiFetch(`/api/fleet-applications/${id}/decision`, {
    method: 'POST',
    body: JSON.stringify({
      decision,
      linkExisting: options.linkExisting === true,
      address: options.address ?? '',
      province: options.province ?? '',
      approval: options.approval,
    }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) {
    const failure = new DecisionError(
      (body as { error?: string }).error ??
        'The decision could not be completed.',
    )
    Object.assign(failure, {
      code: (body as { code?: string }).code,
      existing: (body as { existing?: Array<ExistingSageCustomer> }).existing,
      sageCustomerId: (body as { sageCustomerId?: string }).sageCustomerId,
    })
    throw failure
  }
  return body as FleetApplication
}

// What AR should know about the welcome email, or null when there is nothing to say.
export function describeWelcomeEmail(
  app: Pick<FleetApplication, 'welcomeEmail'>,
): { text: string; problem: boolean } | null {
  const welcome = app.welcomeEmail
  if (!welcome) return null
  switch (welcome.state) {
    case 'sent':
      return {
        text: `Sent ${welcome.sentAt ? new Date(welcome.sentAt).toLocaleString('en-CA', { dateStyle: 'medium', timeStyle: 'short' }) : ''}`.trim(),
        problem: false,
      }
    case 'pending':
    case 'sending':
      return { text: 'Waiting to be sent', problem: false }
    case 'failed':
      return {
        text: `Not sent: ${welcome.error || 'it could not be sent'}. Desk will try again.`,
        problem: true,
      }
    case 'unsure':
      return {
        text: `May not have been sent: ${welcome.error || 'check the ar@ Sent Items'}`,
        problem: true,
      }
    default:
      return null
  }
}

export function effectiveStatus(
  app: Pick<FleetApplication, 'status'>,
): Exclude<FleetApplicationStatus, 'rejected'> {
  return app.status === 'rejected' ? 'declined' : app.status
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
