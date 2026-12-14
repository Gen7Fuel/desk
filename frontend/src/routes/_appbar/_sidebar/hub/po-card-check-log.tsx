import { useQuery } from '@tanstack/react-query'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { format, subDays } from 'date-fns'
import { useState } from 'react'
import type { FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { can, getTokenPayload } from '@/lib/permissions'
import {
  poCardCheckStatuses,
  readPoCardCheckLog,
} from '@/lib/po-card-check-log-api'

export const Route = createFileRoute('/_appbar/_sidebar/hub/po-card-check-log')(
  {
    component: PoCardCheckLog,
    beforeLoad: () => {
      if (
        typeof window !== 'undefined' &&
        !can('hub.fleetCardCompliance', 'read')
      ) {
        throw redirect({ to: '/' })
      }
    },
  },
)

const selectClass =
  'h-9 min-w-36 rounded-md border border-input bg-background px-3 text-sm'

const checkedAtFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'medium',
})

function initialFilters() {
  const today = new Date()
  return {
    site: '',
    status: '',
    from: format(subDays(today, 6), 'yyyy-MM-dd'),
    to: format(today, 'yyyy-MM-dd'),
  }
}

function statusLabel(status: string) {
  return (
    Object.entries(poCardCheckStatuses).find(([key]) => key === status)?.[1] ??
    status
  )
}

function notificationLabel(status: string) {
  if (status === 'unknown') return 'Delivery unconfirmed'
  return status
    .replaceAll('_', ' ')
    .replace(/^./, (initial) => initial.toUpperCase())
}

function PoCardCheckLog() {
  const [filters, setFilters] = useState(initialFilters)
  const [draft, setDraft] = useState(filters)
  const [cursors, setCursors] = useState<Array<string | null>>([null])
  const cursor = cursors.at(-1) ?? null
  const user = getTokenPayload()
  const log = useQuery({
    queryKey: [
      'hub-po-card-check-log',
      user?.userId ?? user?.email,
      filters,
      cursor,
    ],
    queryFn: ({ signal }) => readPoCardCheckLog(filters, cursor, signal),
    gcTime: 0,
    retry: false,
  })
  const invalidDates = Boolean(draft.from && draft.to && draft.from > draft.to)
  const sites = log.data?.sites ?? []

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (invalidDates) return
    setCursors([null])
    setFilters(draft)
  }

  return (
    <div className="flex h-full flex-col gap-5 overflow-auto p-6">
      <div>
        <h2 className="text-2xl font-semibold">PO Card Check Log</h2>
        <p className="text-sm text-muted-foreground">
          Non-active fleet-card results from purchase order entry. Dates and
          times use {checkedAtFormat.resolvedOptions().timeZone}.
        </p>
      </div>

      <form className="flex flex-wrap items-end gap-3" onSubmit={applyFilters}>
        <div className="grid gap-2">
          <Label htmlFor="po-check-site">Site</Label>
          <select
            id="po-check-site"
            className={selectClass}
            value={draft.site}
            onChange={(event) =>
              setDraft({ ...draft, site: event.target.value })
            }
          >
            <option value="">All accessible sites</option>
            {draft.site && !sites.includes(draft.site) && (
              <option value={draft.site}>{draft.site}</option>
            )}
            {sites.map((site) => (
              <option key={site} value={site}>
                {site}
              </option>
            ))}
          </select>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="po-check-status">Card status</Label>
          <select
            id="po-check-status"
            className={selectClass}
            value={draft.status}
            onChange={(event) =>
              setDraft({ ...draft, status: event.target.value })
            }
          >
            <option value="">All statuses</option>
            {Object.entries(poCardCheckStatuses).map(([status, label]) => (
              <option key={status} value={status}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="po-check-from">From</Label>
          <Input
            id="po-check-from"
            type="date"
            value={draft.from}
            max={draft.to || undefined}
            onChange={(event) =>
              setDraft({ ...draft, from: event.target.value })
            }
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="po-check-to">Through</Label>
          <Input
            id="po-check-to"
            type="date"
            value={draft.to}
            min={draft.from || undefined}
            onChange={(event) => setDraft({ ...draft, to: event.target.value })}
          />
        </div>
        <Button type="submit" disabled={invalidDates}>
          Apply filters
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={log.isFetching}
          onClick={() => void log.refetch()}
        >
          Refresh
        </Button>
      </form>

      {invalidDates && (
        <p role="alert" className="text-sm text-destructive">
          The through date must be on or after the from date.
        </p>
      )}
      {log.isPending && <p role="status">Loading card checks…</p>}
      {log.isError && (
        <p role="alert" className="text-sm text-destructive">
          {log.error.message}
        </p>
      )}
      {log.isSuccess && (
        <>
          <div className="rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Checked at</TableHead>
                  <TableHead>Site</TableHead>
                  <TableHead>Card ending</TableHead>
                  <TableHead>Card status</TableHead>
                  <TableHead>Hub account</TableHead>
                  <TableHead>Fleet customer</TableHead>
                  <TableHead>Email notification</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {log.data.events.length === 0 ? (
                  <TableRow>
                    <TableCell
                      colSpan={7}
                      className="py-8 text-center text-muted-foreground"
                    >
                      No card checks matched these filters.
                    </TableCell>
                  </TableRow>
                ) : (
                  log.data.events.map((row) => (
                    <TableRow key={row.id}>
                      <TableCell className="whitespace-nowrap">
                        <time dateTime={row.checkedAt}>
                          {checkedAtFormat.format(new Date(row.checkedAt))}
                        </time>
                      </TableCell>
                      <TableCell>{row.site}</TableCell>
                      <TableCell className="font-mono">
                        •••• {row.cardLast4}
                      </TableCell>
                      <TableCell>{statusLabel(row.status)}</TableCell>
                      <TableCell>{row.hubAccount || 'Unavailable'}</TableCell>
                      <TableCell>
                        {row.fleetCustomerName || 'Unavailable'}
                      </TableCell>
                      <TableCell>
                        {notificationLabel(row.notificationStatus)}
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
          {(cursors.length > 1 || log.data.nextCursor) && (
            <nav
              aria-label="Card check log pages"
              className="flex items-center justify-end gap-3"
            >
              <Button
                variant="outline"
                disabled={cursors.length === 1 || log.isFetching}
                onClick={() => setCursors(cursors.slice(0, -1))}
              >
                Previous
              </Button>
              <span className="text-sm text-muted-foreground">
                Page {cursors.length}
              </span>
              <Button
                variant="outline"
                disabled={!log.data.nextCursor || log.isFetching}
                onClick={() => setCursors([...cursors, log.data.nextCursor])}
              >
                Next
              </Button>
            </nav>
          )}
        </>
      )}
    </div>
  )
}
