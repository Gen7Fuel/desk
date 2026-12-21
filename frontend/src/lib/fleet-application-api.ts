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
    csoCode?: string
    creditLimit: number | null
    gvmAccount: string
    newGvmAccount?: boolean
    gvmAccountReadyAt?: string | null
    cards: Array<{
      number: string
      driverName: string
      vehicle: string
      makeModel: string
      gvmCreatedAt: string | null
    }>
  }
  // The price book push to the station's registers, which runs on after the approval.
  pricebook?: {
    jobId: string
    state: 'idle' | 'running' | 'done' | 'failed' | 'unknown'
    startedAt: string | null
    finishedAt: string | null
    warned: boolean
    pushed?: boolean
    error: string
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
  csoCode: string
  creditLimit: string
  gvmAccount: string
  // True when the account is created in GVM by the approval.
  newGvmAccount: boolean
  cards: Array<{
    ending: string
    driverName: string
    vehicle: string
    makeModel: string
  }>
}

export interface CardCheck {
  ending: string
  number: string
  // free: not in GVM. ours: already on this account. other: belongs to another account.
  state: 'free' | 'ours' | 'other'
  accountName?: string
}

// Where the typed card endings are in GVM. Changes nothing.
export async function checkGvmCards(
  endings: Array<string>,
  gvmAccount: string,
  newGvmAccount: boolean,
): Promise<Array<CardCheck>> {
  const res = await apiFetch('/api/fleet-applications/gvm-cards/check', {
    method: 'POST',
    body: JSON.stringify({ endings, gvmAccount, newGvmAccount }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(
      (body as { error?: string }).error ?? 'Could not check the cards in GVM',
    )
  }
  return (body as { cards: Array<CardCheck> }).cards
}

export interface Station {
  stationName: string
  csoCode: string
}

// The stations in Hub's site settings, with their CStoreOffice codes.
export async function getStations(): Promise<Array<Station>> {
  const res = await apiFetch('/api/fleet-applications/stations')
  const body = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(
      (body as { error?: string }).error ?? 'Could not load the stations',
    )
  }
  return (body as { stations: Array<Station> }).stations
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

export interface ProgressItem {
  key: string
  state: 'done' | 'running' | 'waiting' | 'failed'
  text: string
}

// What has been done for an approval, step by step. Null when no approval was started.
export function approvalChecklist(
  app: Pick<
    FleetApplication,
    | 'status'
    | 'approval'
    | 'approvalProgress'
    | 'pricebook'
    | 'sageCustomerId'
    | 'csoCreatedAt'
    | 'csoCustomerNumber'
    | 'emailsSent'
  >,
  now = Date.now(),
): Array<ProgressItem> | null {
  if (!app.sageCustomerId && !app.approval?.station) return null
  const live = approvalState(app, now)
  const failed = app.approvalProgress?.state === 'failed' && !live
  const cards = app.approval?.cards ?? []
  const cardsDone = cards.filter((c) => c.gvmCreatedAt).length
  const emailSent = Boolean(app.emailsSent.approved)

  const steps: Array<{ key: string; done: boolean; text: [string, string] }> = [
    {
      key: 'sage',
      done: Boolean(app.sageCustomerId),
      text: [
        `Sage Intacct customer created (${app.sageCustomerId})`,
        'Sage Intacct customer',
      ],
    },
    {
      key: 'cso',
      done: Boolean(app.csoCreatedAt),
      text: [
        `CStoreOffice customer created (#${app.csoCustomerNumber})`,
        'CStoreOffice customer',
      ],
    },
    ...(app.approval?.newGvmAccount
      ? [
          {
            key: 'gvmAccount',
            done: Boolean(app.approval.gvmAccountReadyAt),
            text: [
              `GVM account created (${app.approval.gvmAccount})`,
              'GVM account',
            ] as [string, string],
          },
        ]
      : []),
    // With no cards there is nothing to show for GVM cards.
    ...(cards.length
      ? [
          {
            key: 'gvm',
            done: cardsDone === cards.length,
            text: [
              `GVM cards created (${cardsDone} of ${cards.length})`,
              `GVM cards (${cardsDone} of ${cards.length} created)`,
            ] as [string, string],
          },
        ]
      : []),
    {
      key: 'email',
      done: emailSent,
      text: ['Approval email sent', 'Approval email'],
    },
  ]
  // The first step not done is the one running now, or the one that stopped.
  const firstOpen = emailSent ? -1 : steps.findIndex((s) => !s.done)
  const items: Array<ProgressItem> = steps.map((s, i) => {
    if (s.done) return { key: s.key, state: 'done', text: s.text[0] }
    if (i === firstOpen && live?.running)
      return { key: s.key, state: 'running', text: s.text[1] }
    if (i === firstOpen && failed)
      return { key: s.key, state: 'failed', text: s.text[1] }
    return { key: s.key, state: 'waiting', text: s.text[1] }
  })

  const book = app.pricebook
  const station = app.approval?.station ? ` for ${app.approval.station}` : ''
  let price: ProgressItem
  switch (book?.state) {
    case 'running':
      price = {
        key: 'pricebook',
        state: 'running',
        text: `Price book push${station} is running. It takes 2 to 10 minutes.`,
      }
      break
    case 'done':
      price = {
        key: 'pricebook',
        state: 'done',
        text:
          book.pushed === false
            ? `Price book already up to date${station}`
            : `Price book pushed${station}`,
      }
      break
    case 'failed':
      price = {
        key: 'pricebook',
        state: 'failed',
        text: `Price book was not pushed${station}. Push it in CStoreOffice.`,
      }
      break
    case 'unknown':
      price = {
        key: 'pricebook',
        state: 'waiting',
        text: `Price book push${station} was started, but Desk lost track of it. Check CStoreOffice.`,
      }
      break
    default:
      price = { key: 'pricebook', state: 'waiting', text: 'Price book push' }
  }
  // It starts right after the CStoreOffice customer, so it sits there in the list.
  items.splice(2, 0, price)
  return items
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

export class ApprovalEmailError extends Error {
  code?: string
  missing?: Array<{ number: string; accountName?: string }>
  confirmed?: Array<string>
}

// Asks GVM which of the cards are on the account, then sends the approval email for the cards that are.
export async function sendApprovalEmail(
  id: string,
  options: { sendPartial?: boolean } = {},
): Promise<FleetApplication> {
  const res = await apiFetch(`/api/fleet-applications/${id}/approval-email`, {
    method: 'POST',
    body: JSON.stringify({ sendPartial: options.sendPartial === true }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) {
    const failure = new ApprovalEmailError(
      (body as { error?: string }).error ?? 'The email could not be sent.',
    )
    Object.assign(failure, {
      code: (body as { code?: string }).code,
      missing: (body as { missing?: ApprovalEmailError['missing'] }).missing,
      confirmed: (body as { confirmed?: Array<string> }).confirmed,
    })
    throw failure
  }
  return body as FleetApplication
}

// True when the approval stopped after Sage and CStoreOffice, so the email can be sent after a GVM check.
export function canSendApprovalEmail(
  app: Pick<
    FleetApplication,
    'status' | 'sageCustomerId' | 'csoCreatedAt' | 'approval'
  >,
): boolean {
  return (
    (app.status === 'new' || app.status === 'extended') &&
    Boolean(app.sageCustomerId && app.csoCreatedAt && app.approval?.gvmAccount) &&
    (!app.approval?.newGvmAccount || Boolean(app.approval.gvmAccountReadyAt))
  )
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
