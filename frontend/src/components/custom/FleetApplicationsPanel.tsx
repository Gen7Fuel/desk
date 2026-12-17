import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  FleetApplication,
  FleetApplicationStatus,
  MailboxStatus,
} from '@/lib/fleet-application-api'
import {
  FLEET_APPLICATION_STATUS_LABELS,
  firstNationsText,
  getFleetApplications,
  getMailboxStatus,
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
  'approved',
  'rejected',
  'all',
]

const STATUS_STYLE: Record<FleetApplicationStatus, string> = {
  new: 'bg-blue-100 text-blue-800',
  approved: 'bg-green-100 text-green-800',
  rejected: 'bg-gray-100 text-gray-600',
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

function describeMailbox(status: MailboxStatus): { tone: string; text: string } {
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

export function FleetApplicationsPanel() {
  const queryClient = useQueryClient()
  const canUpdate = can('hub.fleetApplications', 'update')
  const [filter, setFilter] = useState<FleetApplicationStatus | 'all'>('new')
  const [selected, setSelected] = useState<FleetApplication | null>(null)

  const {
    data: applications = [],
    isLoading,
    error,
  } = useQuery({
    queryKey: ['fleet-applications'],
    queryFn: getFleetApplications,
  })

  const setStatus = useMutation({
    mutationFn: ({
      id,
      status,
    }: {
      id: string
      status: FleetApplicationStatus
    }) => updateFleetApplication(id, { status }),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ['fleet-applications'] }),
    onError: (err) =>
      alert(err instanceof Error ? err.message : 'Failed to update status'),
  })

  const counts = applications.reduce<Record<string, number>>(
    (acc, a) => ({ ...acc, [a.status]: (acc[a.status] ?? 0) + 1 }),
    {},
  )
  const visible =
    filter === 'all'
      ? applications
      : applications.filter((a) => a.status === filter)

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
                  <div className="text-xs text-muted-foreground">
                    {a.email}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {a.phone}
                  </div>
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
                    {canUpdate && a.status === 'new' && (
                      <>
                        <Button
                          size="sm"
                          disabled={setStatus.isPending}
                          onClick={() =>
                            setStatus.mutate({ id: a._id, status: 'approved' })
                          }
                        >
                          Approve
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={setStatus.isPending}
                          onClick={() =>
                            setStatus.mutate({ id: a._id, status: 'rejected' })
                          }
                        >
                          Reject
                        </Button>
                      </>
                    )}
                    {canUpdate && a.status !== 'new' && (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={setStatus.isPending}
                        onClick={() =>
                          setStatus.mutate({ id: a._id, status: 'new' })
                        }
                      >
                        Reopen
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
    </div>
  )
}
