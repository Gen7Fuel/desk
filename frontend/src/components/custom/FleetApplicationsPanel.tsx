import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  ApprovalEmailError,
  ApprovalInput,
  DecisionError,
  FleetApplication,
  FleetApplicationDecision,
  FleetApplicationStatus,
  MailboxStatus,
} from '@/lib/fleet-application-api'
import {
  FLEET_APPLICATION_STATUS_LABELS,
  PROVINCES,
  approvalChecklist,
  approvalState,
  canSendApprovalEmail,
  checkGvmCards,
  clearFleetApplication,
  decideFleetApplication,
  describeWelcomeEmail,
  effectiveStatus,
  firstNationsText,
  getFleetApplications,
  getGvmAccounts,
  getMailboxStatus,
  getStations,
  sendApprovalEmail,
  updateFleetApplication,
} from '@/lib/fleet-application-api'
import { can } from '@/lib/permissions'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

const FILTERS: Array<FleetApplicationStatus | 'all'> = [
  'new',
  'extended',
  'approved',
  'declined',
  'all',
]

const STATUS_STYLE: Record<FleetApplicationStatus, string> = {
  new: 'bg-blue-100 text-blue-800',
  extended: 'bg-amber-100 text-amber-800',
  approved: 'bg-green-100 text-green-800',
  declined: 'bg-gray-100 text-gray-600',
  rejected: 'bg-gray-100 text-gray-600',
}

const MAILBOX_ADDRESS = 'ar@gen7fuel.com'

const DECISION_COPY: Record<
  FleetApplicationDecision,
  { title: string; confirm: string; email: string }
> = {
  approve: {
    title: 'Approve application',
    confirm: 'Yes, approve',
    email: 'approval',
  },
  extend: {
    title: 'Extend application',
    confirm: 'Yes, extend',
    email: 'extension',
  },
  decline: {
    title: 'Decline application',
    confirm: 'Yes, decline',
    email: 'decline',
  },
}

function formatDate(value: string): string {
  return new Date(value).toLocaleString('en-CA', {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
}

function MailboxStatusLine() {
  const { data, isError } = useQuery({
    queryKey: ['fleet-applications-mailbox-status'],
    queryFn: getMailboxStatus,
    refetchInterval: 60_000,
  })

  let tone = 'text-muted-foreground'
  let text = 'Checking the mailbox status…'
  if (isError) {
    tone = 'text-amber-700'
    text = 'Could not load the mailbox status.'
  } else if (data) {
    ;({ tone, text } = describeMailbox(data))
  }
  return (
    <p className={`mb-4 text-sm ${tone}`} role="status">
      {text}
    </p>
  )
}

function describeMailbox(status: MailboxStatus): {
  tone: string
  text: string
} {
  if (!status.configured) {
    return {
      tone: 'text-amber-700',
      text: 'Mailbox check is off: no mailbox is set up yet, so new applications are not being picked up.',
    }
  }
  if (!status.lastCheckedAt) {
    return { tone: 'text-muted-foreground', text: 'Mailbox check is starting…' }
  }
  const when = formatDate(status.lastCheckedAt)
  if (!status.ok) {
    return {
      tone: 'text-destructive',
      text: `Last mailbox check failed (${when}): ${status.error}`,
    }
  }
  return {
    tone: 'text-green-700',
    text: `Mailbox check working. Last checked ${when}: ${status.created} new, ${status.duplicate} already seen.`,
  }
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid grid-cols-3 gap-2 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="col-span-2 break-words">{value || '—'}</dd>
    </div>
  )
}

function ApplicationDialog({
  application,
  canUpdate,
  onClose,
}: {
  application: FleetApplication
  canUpdate: boolean
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const [notes, setNotes] = useState(application.notes)
  const save = useMutation({
    mutationFn: () => updateFleetApplication(application._id, { notes }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['fleet-applications'] })
      onClose()
    },
    onError: (err) =>
      alert(err instanceof Error ? err.message : 'Failed to save notes'),
  })
  const welcome = describeWelcomeEmail(application)

  return (
    <div className="space-y-4">
      <DialogHeader>
        <DialogTitle>{application.companyName || 'Application'}</DialogTitle>
      </DialogHeader>
      <dl className="space-y-1.5">
        <Detail label="Received" value={formatDate(application.receivedAt)} />
        <Detail label="Name" value={application.name} />
        <Detail label="Email" value={application.email} />
        <Detail label="Phone" value={application.phone} />
        <Detail label="Company" value={application.companyName} />
        <Detail label="First Nations" value={firstNationsText(application)} />
        <Detail
          label="Vehicles"
          value={
            application.vehicles !== null
              ? String(application.vehicles)
              : application.vehiclesRaw
          }
        />
        <Detail label="Main station" value={application.mainStation} />
        {application.extraFields.map((f) => (
          <Detail key={f.label} label={f.label} value={f.value} />
        ))}
        {application.sageCustomerId && (
          <Detail label="Sage customer" value={application.sageCustomerId} />
        )}
        {welcome && <Detail label="Welcome email" value={welcome.text} />}
        {Object.entries(application.emailsSent)
          .filter(([, sentAt]) => sentAt)
          .map(([kind, sentAt]) => (
            <Detail
              key={kind}
              label={`Email sent (${kind})`}
              value={formatDate(sentAt as string)}
            />
          ))}
        {application.reviewedBy && (
          <Detail
            label="Reviewed"
            value={`${application.reviewedBy}${
              application.reviewedAt
                ? `, ${formatDate(application.reviewedAt)}`
                : ''
            }`}
          />
        )}
      </dl>
      {application.warnings.length > 0 && (
        <ul className="list-disc pl-5 text-sm text-amber-700">
          {application.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
      <div className="space-y-1">
        <label htmlFor="application-notes" className="text-sm font-medium">
          Notes
        </label>
        <Textarea
          id="application-notes"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          disabled={!canUpdate}
          rows={3}
        />
      </div>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="ghost" size="sm">
            Close
          </Button>
        </DialogClose>
        {canUpdate && (
          <Button
            size="sm"
            disabled={save.isPending || notes === application.notes}
            onClick={() => save.mutate()}
          >
            {save.isPending ? 'Saving…' : 'Save notes'}
          </Button>
        )}
      </DialogFooter>
    </div>
  )
}

type CardRow = ApprovalInput['cards'][number] & {
  key: number
  created: boolean
}

const emptyCard = (key: number): CardRow => ({
  key,
  created: false,
  ending: '',
  driverName: '',
  vehicle: '',
  makeModel: '',
})

// The end of a stored card number that AR would have typed.
const cardEnding = (number: string) =>
  number.slice(-8).replace(/^0+(?=\d{4})/, '')

function initialCards(application: FleetApplication): Array<CardRow> {
  const saved = application.approval?.cards ?? []
  if (!saved.length) return application.approval ? [] : [emptyCard(0)]
  return saved.map((c, key) => ({
    key,
    created: !!c.gvmCreatedAt,
    ending: cardEnding(c.number),
    driverName: c.driverName,
    vehicle: c.vehicle,
    makeModel: c.makeModel,
  }))
}

// Shows digits in groups of four counted from the right: 12345 -> "1 2345".
function groupFromRight(digits: string): string {
  return digits.replace(/\B(?=(\d{4})+$)/g, ' ')
}

function Field({
  id,
  label,
  ...props
}: { id: string; label: string } & React.ComponentProps<typeof Input>) {
  return (
    <div className="grid gap-1">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} {...props} />
    </div>
  )
}

function CardFields({
  cards,
  onChange,
  disabled,
  problems,
}: {
  cards: Array<CardRow>
  onChange: (cards: Array<CardRow>) => void
  disabled: boolean
  // Messages about a typed card, by the digits typed.
  problems: Record<string, string>
}) {
  const set = (key: number, patch: Partial<CardRow>) =>
    onChange(cards.map((c) => (c.key === key ? { ...c, ...patch } : c)))
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">Fleet cards</legend>
      {cards.map((card, i) => (
        <div
          key={card.key}
          className="grid grid-cols-[1fr_1.4fr_1fr_1.4fr_auto] items-end gap-2"
        >
          <Field
            id={`card-${card.key}-ending`}
            label={`Card ${i + 1} last digits`}
            inputMode="numeric"
            maxLength={9}
            value={groupFromRight(card.ending)}
            disabled={disabled || card.created}
            onChange={(e) =>
              set(card.key, {
                ending: e.target.value.replace(/\D/g, '').slice(0, 8),
              })
            }
          />
          <Field
            id={`card-${card.key}-driver`}
            label="Driver name"
            placeholder={`Driver #${i + 1}`}
            value={card.driverName}
            disabled={disabled || card.created}
            onChange={(e) => set(card.key, { driverName: e.target.value })}
          />
          <Field
            id={`card-${card.key}-vehicle`}
            label="Vehicle #"
            value={card.vehicle}
            disabled={disabled}
            onChange={(e) => set(card.key, { vehicle: e.target.value })}
          />
          <Field
            id={`card-${card.key}-model`}
            label="Make & model"
            value={card.makeModel}
            disabled={disabled}
            onChange={(e) => set(card.key, { makeModel: e.target.value })}
          />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={`Remove card ${i + 1}`}
            disabled={disabled || card.created}
            onClick={() => onChange(cards.filter((c) => c.key !== card.key))}
          >
            Remove
          </Button>
          {problems[card.ending.trim()] && !card.created && (
            <p className="col-span-full text-sm text-destructive" role="alert">
              {problems[card.ending.trim()]}
            </p>
          )}
        </div>
      ))}
      {cards.length === 0 && (
        <p className="text-sm text-muted-foreground">
          No cards. The account is approved without any fleet cards, and the
          email goes out without the welcome letter.
        </p>
      )}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled}
        onClick={() =>
          onChange([
            ...cards,
            emptyCard(
              cards.length ? Math.max(...cards.map((c) => c.key)) + 1 : 0,
            ),
          ])
        }
      >
        Add card
      </Button>
      <p className="text-xs text-muted-foreground">
        Type only the end of each card number. The PIN is its last four digits.
      </p>
    </fieldset>
  )
}

function DecisionDialog({
  application,
  kind,
  onClose,
}: {
  application: FleetApplication
  kind: FleetApplicationDecision
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const copy = DECISION_COPY[kind]
  const [failure, setFailure] = useState<DecisionError | null>(null)
  const [address, setAddress] = useState(application.address)
  const [province, setProvince] = useState(application.province)
  // AR types these for CStoreOffice; not needed once that customer exists.
  const needsAddress = kind === 'approve' && !application.csoCreatedAt
  const addressMissing = needsAddress && (!address.trim() || !province)

  const isApproval = kind === 'approve'
  const [station, setStation] = useState(application.approval?.station ?? '')
  const [creditLimit, setCreditLimit] = useState(
    String(application.approval?.creditLimit ?? ''),
  )
  const [gvmAccount, setGvmAccount] = useState(
    application.approval?.gvmAccount ?? '',
  )
  const [cards, setCards] = useState(() => initialCards(application))
  const [newAccount, setNewAccount] = useState(
    application.approval?.newGvmAccount ?? false,
  )
  const accountLocked =
    cards.some((c) => c.created) || !!application.approval?.gvmAccountReadyAt
  const accounts = useQuery({
    queryKey: ['fleet-gvm-accounts'],
    queryFn: getGvmAccounts,
    enabled: isApproval,
    retry: false,
  })
  const accountNames = accounts.data ?? []
  const stations = useQuery({
    queryKey: ['fleet-stations'],
    queryFn: getStations,
    enabled: isApproval,
    retry: false,
  })
  const stationList = stations.data ?? []
  // Pick the station the customer named in the form, when it is the same name.
  useEffect(() => {
    if (station || !stationList.length) return
    const wanted = application.mainStation.trim().toLowerCase()
    const match = stationList.find(
      (s) => wanted && s.stationName.trim().toLowerCase() === wanted,
    )
    if (match) setStation(match.stationName)
  }, [station, stationList, application.mainStation])
  const csoCode =
    stationList.find((s) => s.stationName === station)?.csoCode ?? ''
  const cardsMissing = cards.some((c) => c.ending.length < 4)

  // Ask GVM where the typed cards are, once typing pauses. A card that belongs to another account
  // blocks the form.
  const toCheck = cards
    .filter((c) => !c.created && /^\d{4,8}$/.test(c.ending.trim()))
    .map((c) => c.ending.trim())
  const checkKey = JSON.stringify([toCheck, gvmAccount, newAccount])
  const [settledKey, setSettledKey] = useState(checkKey)
  useEffect(() => {
    const timer = setTimeout(() => setSettledKey(checkKey), 600)
    return () => clearTimeout(timer)
  }, [checkKey])
  const checking = useQuery({
    queryKey: ['fleet-card-check', settledKey],
    queryFn: () => checkGvmCards(toCheck, gvmAccount.trim(), newAccount),
    enabled: isApproval && !!gvmAccount.trim() && toCheck.length > 0,
    retry: false,
    staleTime: 0,
  })
  const checkWaiting =
    toCheck.length > 0 &&
    !!gvmAccount.trim() &&
    (settledKey !== checkKey || checking.isFetching || !checking.data)
  const problems: Record<string, string> = {}
  if (settledKey === checkKey) {
    for (const c of checking.data ?? []) {
      if (c.state === 'other') {
        problems[c.ending] =
          `This card is assigned to another account: ${c.accountName || 'unknown account'}. Change the digits or remove it.`
      }
    }
  }
  const cardsBlocked =
    Object.keys(problems).length > 0 || (toCheck.length > 0 && !!checking.error)
  const approvalMissing =
    isApproval &&
    (!csoCode ||
      !gvmAccount.trim() ||
      cardsMissing ||
      cardsBlocked ||
      checkWaiting)

  const run = useMutation({
    mutationFn: (linkExisting: boolean) =>
      decideFleetApplication(application._id, kind, {
        linkExisting,
        address,
        province,
        ...(isApproval && {
          approval: {
            station,
            csoCode,
            creditLimit,
            gvmAccount: gvmAccount.trim(),
            newGvmAccount: newAccount,
            cards: cards.map(({ ending, driverName, vehicle, makeModel }) => ({
              ending,
              driverName,
              vehicle,
              makeModel,
            })),
          },
        }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['fleet-applications'] })
      onClose()
    },
    onError: (err) => {
      setFailure(err)
      queryClient.invalidateQueries({ queryKey: ['fleet-applications'] })
    },
  })

  const existing = failure?.code === 'sage_customer_exists' ? failure : null
  const name = application.companyName || application.name

  return (
    <div className="space-y-4">
      <DialogHeader>
        <DialogTitle>{copy.title}</DialogTitle>
      </DialogHeader>

      {!existing && (
        <div className="space-y-2 text-sm">
          <p>
            <strong>{name}</strong> ({application.email})
          </p>
          {kind === 'approve' && !application.sageCustomerId && (
            <p>
              This will create the customer in Sage Intacct and in CStoreOffice,
              create the cards in GVM, then send the {copy.email} email and
              welcome letter to {application.email} from {MAILBOX_ADDRESS}.
            </p>
          )}
          {kind === 'approve' && application.sageCustomerId && (
            <p>
              The customer already exists in Sage Intacct (
              {application.sageCustomerId}).{' '}
              {application.csoCreatedAt
                ? 'It is also in CStoreOffice, so this will'
                : 'This will create it in CStoreOffice, then'}{' '}
              create any missing GVM cards and send the {copy.email} email and
              welcome letter to {application.email} from {MAILBOX_ADDRESS}.
            </p>
          )}
          {needsAddress && (
            <div className="grid gap-3 pt-1">
              <div className="grid gap-1">
                <Label htmlFor="fleet-address">
                  Address (for CStoreOffice)
                </Label>
                <Input
                  id="fleet-address"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  disabled={run.isPending}
                />
              </div>
              <div className="grid gap-1">
                <Label htmlFor="fleet-province">Province</Label>
                <select
                  id="fleet-province"
                  className="h-9 rounded-md border bg-background px-3 text-sm"
                  value={province}
                  onChange={(e) => setProvince(e.target.value)}
                  disabled={run.isPending}
                >
                  <option value="">Select province…</option>
                  {PROVINCES.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}
          {isApproval && (
            <div className="space-y-3 pt-1">
              <div className="grid grid-cols-3 gap-3">
                <div className="grid gap-1">
                  <Label htmlFor="fleet-station">Station</Label>
                  <select
                    id="fleet-station"
                    className="h-9 rounded-md border bg-background px-3 text-sm"
                    value={station}
                    disabled={run.isPending || stations.isFetching}
                    onChange={(e) => setStation(e.target.value)}
                  >
                    <option value="">
                      {stations.isFetching
                        ? 'Loading stations…'
                        : 'Select station…'}
                    </option>
                    {stationList.map((s) => (
                      <option key={s.csoCode} value={s.stationName}>
                        {s.stationName}
                      </option>
                    ))}
                  </select>
                  {application.mainStation && (
                    <p className="text-xs text-muted-foreground">
                      The form says: {application.mainStation}
                    </p>
                  )}
                  {stations.isError && (
                    <p className="text-xs text-destructive">
                      {stations.error.message}
                    </p>
                  )}
                </div>
                <Field
                  id="fleet-limit"
                  label="Weekly credit limit (optional)"
                  inputMode="decimal"
                  value={creditLimit}
                  disabled={run.isPending}
                  onChange={(e) => setCreditLimit(e.target.value)}
                />
                <div className="grid gap-1">
                  <Label htmlFor="fleet-gvm-account">GVM account</Label>
                  <div className="flex gap-3 text-xs">
                    <label className="flex items-center gap-1">
                      <input
                        type="radio"
                        name="fleet-gvm-mode"
                        checked={!newAccount}
                        disabled={run.isPending || accountLocked}
                        onChange={() => {
                          setNewAccount(false)
                          setGvmAccount('')
                        }}
                      />
                      Pick from the list
                    </label>
                    <label className="flex items-center gap-1">
                      <input
                        type="radio"
                        name="fleet-gvm-mode"
                        checked={newAccount}
                        disabled={run.isPending || accountLocked}
                        onChange={() => {
                          setNewAccount(true)
                          setGvmAccount(application.companyName)
                        }}
                      />
                      Create a new account
                    </label>
                  </div>
                  {newAccount ? (
                    <Input
                      id="fleet-gvm-account"
                      aria-label="New GVM account name"
                      value={gvmAccount}
                      maxLength={100}
                      disabled={run.isPending || accountLocked}
                      onChange={(e) => setGvmAccount(e.target.value)}
                    />
                  ) : (
                    <select
                      id="fleet-gvm-account"
                      className="h-9 rounded-md border bg-background px-3 text-sm"
                      value={gvmAccount}
                      disabled={
                        run.isPending || accounts.isFetching || accountLocked
                      }
                      onChange={(e) => setGvmAccount(e.target.value)}
                    >
                      <option value="">
                        {accounts.isFetching
                          ? 'Loading from GVM…'
                          : 'Select account…'}
                      </option>
                      {gvmAccount && !accountNames.includes(gvmAccount) && (
                        <option value={gvmAccount}>{gvmAccount}</option>
                      )}
                      {accountNames.map((a) => (
                        <option key={a} value={a}>
                          {a}
                        </option>
                      ))}
                    </select>
                  )}
                  {newAccount && (
                    <p className="text-xs text-muted-foreground">
                      Created in GVM during the approval, with the Sage customer
                      number as its code. If an account with this name already
                      exists, it is used.
                    </p>
                  )}
                </div>
              </div>
              {!newAccount && accounts.error && (
                <p className="text-destructive" role="alert">
                  {accounts.error.message}
                </p>
              )}
              {!newAccount && !accounts.isFetching && (
                <button
                  type="button"
                  className="text-xs underline"
                  onClick={() => accounts.refetch()}
                >
                  Account missing? Create it in GVM, then reload the list
                </button>
              )}
              <CardFields
                cards={cards}
                onChange={setCards}
                disabled={run.isPending}
                problems={problems}
              />
              {toCheck.length > 0 && checkWaiting && !cardsBlocked && (
                <p className="text-xs text-muted-foreground">
                  Checking the cards in GVM…
                </p>
              )}
              {toCheck.length > 0 && checking.error && (
                <p className="text-sm text-destructive" role="alert">
                  Could not check the cards in GVM: {checking.error.message}
                </p>
              )}
            </div>
          )}
          {kind !== 'approve' && (
            <p>
              This will send the {copy.email} email to {application.email} from{' '}
              {MAILBOX_ADDRESS}. Nothing is changed in Sage Intacct.
            </p>
          )}
          <p className="text-muted-foreground">
            Each email is sent once and cannot be sent again.
          </p>
        </div>
      )}

      {existing && (
        <div className="space-y-2 text-sm">
          <p>
            A customer named <strong>{name}</strong> already exists in Sage
            Intacct:
          </p>
          <ul className="list-disc pl-5">
            {existing.existing?.map((c) => (
              <li key={c.id}>
                {c.id} ({c.status || 'unknown status'})
              </li>
            ))}
          </ul>
          <p>
            Link this application to the existing customer instead of creating a
            new one? The {copy.email} email will then be sent to{' '}
            {application.email}.
          </p>
        </div>
      )}

      {failure && !existing && (
        <p className="text-sm text-destructive" role="alert">
          {failure.message}
        </p>
      )}

      <DialogFooter>
        <DialogClose asChild>
          <Button variant="ghost" size="sm">
            Cancel
          </Button>
        </DialogClose>
        {existing ? (
          <Button
            size="sm"
            disabled={run.isPending || existing.existing?.length !== 1}
            onClick={() => run.mutate(true)}
          >
            {run.isPending ? 'Working…' : 'Link existing and send email'}
          </Button>
        ) : (
          <Button
            size="sm"
            disabled={run.isPending || addressMissing || approvalMissing}
            onClick={() => {
              setFailure(null)
              run.mutate(false)
            }}
          >
            {run.isPending ? 'Working…' : copy.confirm}
          </Button>
        )}
      </DialogFooter>
    </div>
  )
}

const PROGRESS_MARK = {
  done: '✓',
  running: '…',
  failed: '✗',
  waiting: '○',
} as const

const PROGRESS_STYLE = {
  done: 'text-green-700',
  running: 'text-blue-700',
  failed: 'text-destructive',
  waiting: 'text-muted-foreground',
} as const

// What has been done for an approval, so AR can see how far it got.
function ProgressList({ application }: { application: FleetApplication }) {
  const items = approvalChecklist(application)
  if (!items) return null
  return (
    <ul className="mt-1 space-y-0.5" aria-label="Approval progress">
      {items.map((item) => (
        <li key={item.key} className={`text-xs ${PROGRESS_STYLE[item.state]}`}>
          <span aria-hidden className="mr-1 inline-block w-3">
            {PROGRESS_MARK[item.state]}
          </span>
          {item.text}
        </li>
      ))}
    </ul>
  )
}

// For an approval that stopped part way: asks GVM about the cards, then sends the email for the ones that exist.
function ApprovalEmailDialog({
  application,
  onClose,
}: {
  application: FleetApplication
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const send = useMutation<FleetApplication, ApprovalEmailError, boolean>({
    mutationFn: (sendPartial) =>
      sendApprovalEmail(application._id, { sendPartial }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['fleet-applications'] })
      onClose()
    },
  })
  const cards = application.approval?.cards ?? []
  const problem = send.error
  const missing = problem?.code === 'cards_missing' ? problem : null
  const confirmed = missing?.confirmed ?? []

  return (
    <div className="space-y-4">
      <DialogHeader>
        <DialogTitle>Check GVM and send email</DialogTitle>
      </DialogHeader>
      <div className="space-y-2 text-sm">
        <p>
          Desk will look up {cards.length === 1 ? 'the card' : 'each card'} in
          GVM, then send the approval email to{' '}
          <strong>{application.email}</strong> from {MAILBOX_ADDRESS}.
        </p>
        <p>
          The attached letter lists only cards that GVM shows on the account{' '}
          <strong>{application.approval?.gvmAccount}</strong>.
        </p>
        {cards.length > 0 && (
          <ul className="list-disc pl-5 text-xs text-muted-foreground">
            {cards.map((c) => (
              <li key={c.number}>{c.number}</li>
            ))}
          </ul>
        )}
      </div>
      {problem && (
        <div className="space-y-1 text-sm text-destructive" role="alert">
          <p>{problem.message}</p>
          {missing?.missing && (
            <ul className="list-disc pl-5 text-xs">
              {missing.missing.map((m) => (
                <li key={m.number}>
                  {m.number}
                  {m.accountName
                    ? ` is on another account: ${m.accountName}`
                    : ' is not in GVM'}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="ghost" size="sm">
            Cancel
          </Button>
        </DialogClose>
        {missing && confirmed.length > 0 ? (
          <Button
            size="sm"
            disabled={send.isPending}
            onClick={() => send.mutate(true)}
          >
            {send.isPending
              ? 'Sending…'
              : `Send for the ${confirmed.length} card${confirmed.length === 1 ? '' : 's'} that exist`}
          </Button>
        ) : (
          !missing &&
          problem?.code !== 'no_cards' && (
            <Button
              size="sm"
              disabled={send.isPending}
              onClick={() => send.mutate(false)}
            >
              {send.isPending ? 'Checking GVM…' : 'Check GVM and send email'}
            </Button>
          )
        )}
      </DialogFooter>
    </div>
  )
}

function ClearDialog({
  application,
  onClose,
}: {
  application: FleetApplication
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const clear = useMutation({
    mutationFn: () => clearFleetApplication(application._id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['fleet-applications'] })
      onClose()
    },
  })

  return (
    <div className="space-y-4">
      <DialogHeader>
        <DialogTitle>Clear application</DialogTitle>
      </DialogHeader>
      <div className="space-y-2 text-sm">
        <p>
          Remove <strong>{application.companyName || application.name}</strong>{' '}
          ({application.email}), received {formatDate(application.receivedAt)},
          from the list?
        </p>
        <p>No email is sent to the applicant. This cannot be undone here.</p>
        {application.sageCustomerId && (
          <p className="text-amber-700">
            The customer {application.sageCustomerId} stays in Sage Intacct and
            anything created in CStoreOffice stays too.
          </p>
        )}
      </div>
      {clear.error && (
        <p className="text-sm text-destructive" role="alert">
          {clear.error.message}
        </p>
      )}
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="ghost" size="sm">
            Cancel
          </Button>
        </DialogClose>
        <Button
          size="sm"
          variant="destructive"
          disabled={clear.isPending}
          onClick={() => clear.mutate()}
        >
          {clear.isPending ? 'Clearing…' : 'Yes, clear'}
        </Button>
      </DialogFooter>
    </div>
  )
}

export function FleetApplicationsPanel() {
  const canUpdate = can('fleet.fleetApplications', 'update')
  const [filter, setFilter] = useState<FleetApplicationStatus | 'all'>('new')
  const [selected, setSelected] = useState<FleetApplication | null>(null)

  const {
    data: applications = [],
    isLoading,
    error,
  } = useQuery({
    queryKey: ['fleet-applications'],
    queryFn: getFleetApplications,
    // Follow an approval that is running in the background.
    refetchInterval: (query) =>
      query.state.data?.some(
        (a) => approvalState(a)?.running || a.pricebook?.state === 'running',
      )
        ? 4000
        : false,
  })

  const [decision, setDecision] = useState<{
    application: FleetApplication
    kind: FleetApplicationDecision
  } | null>(null)

  const [clearing, setClearing] = useState<FleetApplication | null>(null)
  const [emailing, setEmailing] = useState<FleetApplication | null>(null)

  const counts = applications.reduce<Record<string, number>>(
    (acc, a) => ({
      ...acc,
      [effectiveStatus(a)]: (acc[effectiveStatus(a)] ?? 0) + 1,
    }),
    {},
  )
  const visible =
    filter === 'all'
      ? applications
      : applications.filter((a) => effectiveStatus(a) === filter)

  return (
    <div className="p-6">
      <div className="mb-2">
        <h1 className="text-lg font-semibold">Fleet Applications</h1>
        <p className="text-sm text-muted-foreground">
          Sign-ups received from the website Fleet form.
        </p>
      </div>
      <MailboxStatusLine />

      <div className="mb-4 flex gap-1">
        {FILTERS.map((f) => (
          <Button
            key={f}
            size="sm"
            variant={filter === f ? 'default' : 'outline'}
            onClick={() => setFilter(f)}
          >
            {f === 'all' ? 'All' : FLEET_APPLICATION_STATUS_LABELS[f]}
            {f !== 'all' && ` (${counts[f] ?? 0})`}
          </Button>
        ))}
      </div>

      {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
      {error && (
        <p className="text-sm text-destructive">
          Failed to load fleet applications.
        </p>
      )}

      {!isLoading && !error && (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Received</TableHead>
              <TableHead>Company</TableHead>
              <TableHead>Contact</TableHead>
              <TableHead>First Nations</TableHead>
              <TableHead>Vehicles</TableHead>
              <TableHead>Main Station</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="w-48"></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.length === 0 && (
              <TableRow>
                <TableCell
                  colSpan={8}
                  className="text-center text-sm text-muted-foreground"
                >
                  No applications found.
                </TableCell>
              </TableRow>
            )}
            {visible.map((a) => (
              <TableRow key={a._id}>
                <TableCell className="whitespace-nowrap">
                  {formatDate(a.receivedAt)}
                </TableCell>
                <TableCell>
                  {a.companyName || '—'}
                  <ProgressList application={a} />
                  {approvalState(a) && (
                    <div
                      className={`text-xs ${approvalState(a)?.running ? 'text-blue-700' : 'text-destructive'}`}
                    >
                      {approvalState(a)?.text}
                    </div>
                  )}
                  {describeWelcomeEmail(a)?.problem && (
                    <div className="text-xs text-amber-700">
                      Welcome email problem. Open Details.
                    </div>
                  )}
                  {a.warnings.length > 0 && (
                    <Badge
                      variant="outline"
                      className="ml-2 bg-amber-100 text-amber-800"
                    >
                      Check details
                    </Badge>
                  )}
                </TableCell>
                <TableCell>
                  <div>{a.name}</div>
                  <div className="text-xs text-muted-foreground">{a.email}</div>
                  <div className="text-xs text-muted-foreground">{a.phone}</div>
                </TableCell>
                <TableCell>{firstNationsText(a)}</TableCell>
                <TableCell>
                  {a.vehicles !== null ? a.vehicles : a.vehiclesRaw || '—'}
                </TableCell>
                <TableCell>{a.mainStation || '—'}</TableCell>
                <TableCell>
                  <Badge variant="outline" className={STATUS_STYLE[a.status]}>
                    {FLEET_APPLICATION_STATUS_LABELS[a.status]}
                  </Badge>
                </TableCell>
                <TableCell>
                  <div className="flex items-center justify-end gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setSelected(a)}
                    >
                      Details
                    </Button>
                    {canUpdate &&
                      !approvalState(a)?.running &&
                      (a.status === 'new' || a.status === 'extended') && (
                        <>
                          <Button
                            size="sm"
                            onClick={() =>
                              setDecision({ application: a, kind: 'approve' })
                            }
                          >
                            Approve
                          </Button>
                          {a.status === 'new' && (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() =>
                                setDecision({ application: a, kind: 'extend' })
                              }
                            >
                              Extend
                            </Button>
                          )}
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() =>
                              setDecision({ application: a, kind: 'decline' })
                            }
                          >
                            Decline
                          </Button>
                        </>
                      )}
                    {canUpdate &&
                      !approvalState(a)?.running &&
                      approvalState(a) &&
                      canSendApprovalEmail(a) && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setEmailing(a)}
                        >
                          Check GVM and send email
                        </Button>
                      )}
                    {canUpdate && !approvalState(a)?.running && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-destructive"
                        onClick={() => setClearing(a)}
                      >
                        Clear
                      </Button>
                    )}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      <Dialog
        open={!!selected}
        onOpenChange={(open) => {
          if (!open) setSelected(null)
        }}
      >
        <DialogPortal>
          <DialogOverlay className="fixed inset-0 z-50 bg-black/50" />
          <DialogContent className="fixed left-1/2 top-1/2 z-50 max-h-[90vh] w-full max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border bg-background p-6 shadow-lg">
            {selected && (
              <ApplicationDialog
                application={selected}
                canUpdate={canUpdate}
                onClose={() => setSelected(null)}
              />
            )}
          </DialogContent>
        </DialogPortal>
      </Dialog>
      <Dialog
        open={!!clearing}
        onOpenChange={(open) => {
          if (!open) setClearing(null)
        }}
      >
        <DialogPortal>
          <DialogOverlay className="fixed inset-0 z-50 bg-black/50" />
          <DialogContent className="fixed left-1/2 top-1/2 z-50 w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border bg-background p-6 shadow-lg">
            {clearing && (
              <ClearDialog
                application={clearing}
                onClose={() => setClearing(null)}
              />
            )}
          </DialogContent>
        </DialogPortal>
      </Dialog>
      <Dialog
        open={!!emailing}
        onOpenChange={(open) => {
          if (!open) setEmailing(null)
        }}
      >
        <DialogPortal>
          <DialogOverlay className="fixed inset-0 z-50 bg-black/50" />
          <DialogContent className="fixed left-1/2 top-1/2 z-50 w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border bg-background p-6 shadow-lg">
            {emailing && (
              <ApprovalEmailDialog
                application={emailing}
                onClose={() => setEmailing(null)}
              />
            )}
          </DialogContent>
        </DialogPortal>
      </Dialog>
      <Dialog
        open={!!decision}
        onOpenChange={(open) => {
          if (!open) setDecision(null)
        }}
      >
        <DialogPortal>
          <DialogOverlay className="fixed inset-0 z-50 bg-black/50" />
          <DialogContent
            className={`fixed left-1/2 top-1/2 z-50 max-h-[90vh] w-full -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border bg-background p-6 shadow-lg ${decision?.kind === 'approve' ? 'max-w-4xl' : 'max-w-md'}`}
          >
            {decision && (
              <DecisionDialog
                application={decision.application}
                kind={decision.kind}
                onClose={() => setDecision(null)}
              />
            )}
          </DialogContent>
        </DialogPortal>
      </Dialog>
    </div>
  )
}
