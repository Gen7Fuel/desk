import { createFileRoute } from '@tanstack/react-router'
import { ArrowRight, Check, ChevronDown, FileSearch, Search } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type { BookworksDraftStep } from '@/components/custom/BookworksDraft'
import type {
  BookworksEntityId,
  BookworksInvoice,
  BookworksSearch,
} from '@/lib/bookworks-api'
import { BookworksDraft } from '@/components/custom/BookworksDraft'
import { can } from '@/lib/permissions'
import { searchBookworksInvoices } from '@/lib/bookworks-api'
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

export const Route = createFileRoute('/_appbar/_sidebar/hub/intacct/bookworks')(
  { component: Bookworks },
)

const money = (value: number | null) =>
  value == null
    ? 'Unavailable'
    : value.toLocaleString('en-CA', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })
// Bookworks returns accounting dates as timezone-less timestamps. Keep the
// calendar date instead of shifting it to the user's browser timezone.
const date = (value: string | null) => value?.slice(0, 10) || 'Unavailable'
const status = (posted: boolean | null) =>
  posted === true ? 'Posted' : posted === false ? 'Not posted' : 'Unknown'

const steps = [
  { id: 'find', title: 'Find invoice', hint: 'Select a posted invoice' },
  { id: 'vendor', title: 'Match vendor', hint: 'Confirm the Intacct vendor' },
  { id: 'review', title: 'Review draft', hint: 'Check accounts and amounts' },
  { id: 'create', title: 'Create draft', hint: 'Send an unposted bill' },
] as const

function WorkflowProgress({ stage }: { stage: BookworksDraftStep | 'find' }) {
  const current = stage === 'complete' ? steps.length : steps.findIndex((step) => step.id === stage)

  return (
    <ol aria-label="BookWorks to Intacct progress" className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3">
      {steps.map((step, index) => {
        const done = index < current
        const active = index === current
        return (
          <li
            key={step.id}
            aria-current={active ? 'step' : undefined}
            className={
              'flex items-start gap-2 rounded-xl border p-3 sm:gap-3 sm:p-4 ' +
              (active
                ? 'border-indigo-400/50 bg-indigo-500/15'
                : done
                  ? 'border-emerald-500/25 bg-emerald-500/8'
                  : 'border-slate-800 bg-slate-900/65')
            }
          >
            <span
              aria-hidden="true"
              className={
                'flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold sm:size-8 ' +
                (active
                  ? 'bg-indigo-400 text-slate-950'
                  : done
                    ? 'bg-emerald-400/15 text-emerald-300'
                    : 'bg-slate-800 text-slate-300')
              }
            >
              {done ? <Check className="size-4" /> : index + 1}
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-semibold text-slate-100">{step.title}</span>
              <span className={'mt-0.5 block text-xs ' + (done ? 'text-emerald-300' : 'text-slate-400')}>
                {done ? 'Complete' : step.hint}
              </span>
              <span className="sr-only">{active ? 'Current step' : done ? '' : 'Upcoming'}</span>
            </span>
          </li>
        )
      })}
    </ol>
  )
}

export function Bookworks() {
  const [entityId, setEntityId] = useState<BookworksEntityId>('T010')
  const [writePending, setWritePending] = useState(false)
  const [invoiceNumber, setInvoiceNumber] = useState('')
  const [results, setResults] = useState<BookworksSearch | null>(null)
  const [selected, setSelected] = useState<BookworksInvoice | null>(null)
  const [showResults, setShowResults] = useState(true)
  const [draftStep, setDraftStep] = useState<BookworksDraftStep>('vendor')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const controller = useRef<AbortController | null>(null)
  const canUpdate = can('hub.intacct', 'update')
  useEffect(() => () => controller.current?.abort(), [])

  async function search(number: string, offset = 0) {
    if (writePending) return
    controller.current?.abort()
    const current = new AbortController()
    controller.current = current
    setLoading(true)
    setError('')
    setSelected(null)
    setShowResults(true)
    setDraftStep('vendor')
    setResults(null)
    try {
      const data = await searchBookworksInvoices(number, offset, current.signal)
      if (!current.signal.aborted) setResults(data)
    } catch (err) {
      if (!current.signal.aborted)
        setError(err instanceof Error ? err.message : 'Invoice lookup failed.')
    } finally {
      if (!current.signal.aborted) setLoading(false)
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    const number = invoiceNumber.trim()
    if (!number) {
      setError('Enter an invoice number.')
      return
    }
    void search(number)
  }

  return (
    <div className="dark mx-auto max-w-6xl space-y-5 rounded-2xl bg-[#0b1220] p-3 text-slate-100 sm:p-6 lg:p-8 [color-scheme:dark]">
      <header className="flex flex-wrap items-start justify-between gap-5 rounded-2xl border border-indigo-400/20 bg-linear-to-br from-[#1c2746] via-[#141f35] to-[#111b2d] p-5 sm:p-6">
        <div>
          <h1 className="flex flex-wrap items-center gap-x-3 gap-y-1 text-2xl font-semibold tracking-tight sm:text-3xl">
            BookWorks <ArrowRight className="size-5 text-indigo-300" aria-hidden="true" /> Intacct
          </h1>
          <p className="mt-2 text-sm text-slate-300">
            Create an accounts payable draft from a posted BookWorks invoice.
          </p>
        </div>
        {canUpdate && (
          <div className="w-full rounded-xl border border-slate-700 bg-slate-950/45 p-3 sm:w-auto sm:min-w-64">
            <Label htmlFor="bookworks-intacct-entity" className="mb-2 text-xs text-slate-300">Intacct destination</Label>
            <select
              id="bookworks-intacct-entity"
              className={
                'h-10 w-full rounded-lg border bg-slate-900 px-3 text-sm font-semibold focus-visible:ring-2 focus-visible:ring-indigo-300 disabled:opacity-50 ' +
                (entityId === 'A210' ? 'border-amber-400/40 text-amber-200' : 'border-cyan-400/35 text-cyan-200')
              }
              value={entityId}
              disabled={writePending}
              onChange={(event) => {
                if (!writePending) {
                  setEntityId(event.target.value === 'A210' ? 'A210' : 'T010')
                  setDraftStep('vendor')
                }
              }}
            >
              <option value="T010">Test (T010)</option>
              <option value="A210">Production (A210 · Gen7 LP)</option>
            </select>
          </div>
        )}
      </header>
      {canUpdate && (
        <WorkflowProgress stage={selected?.posted === true ? draftStep : 'find'} />
      )}
      <section aria-labelledby="bookworks-search-heading" className="space-y-4 rounded-2xl border border-slate-800 bg-[#111b2c] p-4 sm:p-5">
        <div className="flex items-center gap-3">
          <span className="rounded-lg bg-indigo-400/12 p-2 text-indigo-300">
            <FileSearch className="size-5" aria-hidden="true" />
          </span>
          <div>
            <h2 id="bookworks-search-heading" className="font-semibold text-slate-100">Find a BookWorks invoice</h2>
            <p className="mt-0.5 text-sm text-slate-400">Search by exact invoice number.</p>
          </div>
        </div>
      <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
        <div className="w-full space-y-2 sm:w-80">
          <Label htmlFor="bookworks-invoice-number">Invoice #</Label>
          <Input
            id="bookworks-invoice-number"
            placeholder="e.g. IN08676002"
            className="h-10 border-slate-700 bg-slate-950/50 placeholder:text-slate-500"
            value={invoiceNumber}
            maxLength={100}
            onChange={(event) => setInvoiceNumber(event.target.value)}
          />
        </div>
        <Button
          type="submit"
          className="h-10 bg-indigo-400 font-semibold text-slate-950 hover:bg-indigo-300 focus-visible:ring-indigo-300"
          disabled={loading || writePending || !invoiceNumber.trim()}
        >
          <Search aria-hidden="true" className="size-4" />
          {loading ? 'Searching…' : 'Search invoices'}
        </Button>
      </form>
      {error && (
        <p role="alert" className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-200">
          {error}
        </p>
      )}
      <div aria-live="polite">
        {loading && (
          <p role="status" className="text-sm text-indigo-200">
            Searching BookWorks…
          </p>
        )}
        {results && selected && !showResults && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-3 text-sm">
            <span className="text-emerald-300">Selected · {selected.invoiceNumber}</span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-indigo-200 hover:bg-indigo-400/15"
              disabled={writePending}
              onClick={() => setShowResults(true)}
            >
              Change invoice
            </Button>
          </div>
        )}
        {results && showResults && (
          <section aria-label="Invoice results" className="space-y-3">
            <h2 className="text-lg font-medium">
              Results for {results.invoiceNumber}
            </h2>
            {results.warnings.map((warning) => (
              <p key={warning} className="text-sm text-amber-200">
                {warning}
              </p>
            ))}
            {!results.invoices.length ? (
              <p className="rounded-lg border border-slate-800 bg-slate-950/40 p-3 text-sm text-slate-300">
                No invoices found for “{results.invoiceNumber}” on this page.
              </p>
            ) : (
              <div className="overflow-x-auto rounded-md border">
                <Table className="min-w-150">
                  <TableHeader className="bg-slate-950/35 [&_th]:text-slate-400">
                    <TableRow className="border-slate-800 hover:bg-transparent">
                      <TableHead>Invoice #</TableHead>
                      <TableHead>Vendor</TableHead>
                      <TableHead>Invoice date</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="text-right">Amount</TableHead>
                      <TableHead>Details</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {results.invoices.map((invoice) => (
                      <TableRow
                        key={invoice.id}
                        className="border-slate-800 hover:bg-slate-800/45 data-[state=selected]:bg-indigo-400/10"
                        data-state={
                          selected?.id === invoice.id ? 'selected' : undefined
                        }
                      >
                        <TableCell className="font-mono font-medium text-indigo-200">
                          {invoice.invoiceNumber}
                        </TableCell>
                        <TableCell>
                          {invoice.vendorName ||
                            invoice.vendorCode ||
                            'Unavailable'}
                        </TableCell>
                        <TableCell>{date(invoice.invoiceDate)}</TableCell>
                        <TableCell>
                          <span className={'inline-flex rounded-full px-2 py-1 text-xs font-medium ' +
                            (invoice.posted === true
                              ? 'bg-emerald-400/12 text-emerald-200'
                              : 'bg-amber-400/12 text-amber-200')}>
                            {status(invoice.posted)}
                          </span>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {money(invoice.totalAmount)}
                        </TableCell>
                        <TableCell>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="border-indigo-300/35 bg-indigo-400/10 text-indigo-100 hover:bg-indigo-400/25"
                            disabled={writePending}
                            aria-label={`View invoice ${invoice.invoiceNumber} from ${invoice.vendorCode || 'unknown vendor'} (record ${invoice.id})`}
                            aria-pressed={selected?.id === invoice.id}
                            onClick={() => {
                              if (selected?.id !== invoice.id) setDraftStep('vendor')
                              setSelected(invoice)
                              setShowResults(false)
                            }}
                          >
                            {invoice.posted === true && canUpdate ? 'Use invoice' : 'View details'}
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
            {(results.hasMore || results.offset > 0) && (
              <div className="flex items-center gap-3">
                <Button
                  type="button"
                  variant="outline"
                    disabled={loading || writePending || results.offset === 0}
                  onClick={() =>
                    void search(
                      results.invoiceNumber,
                      Math.max(0, results.offset - results.pageSize),
                    )
                  }
                >
                  Previous
                </Button>
                <span className="text-sm">
                  Page {Math.floor(results.offset / results.pageSize) + 1}
                </span>
                <Button
                  type="button"
                  variant="outline"
                    disabled={loading || writePending || !results.hasMore}
                  onClick={() =>
                    void search(
                      results.invoiceNumber,
                      results.offset + results.pageSize,
                    )
                  }
                >
                  Next
                </Button>
              </div>
            )}
          </section>
        )}
      </div>
      </section>
      {selected && canUpdate && (
        <BookworksDraft
          key={`${selected.id}-${entityId}`}
          invoice={selected}
          entityId={entityId}
          onWritePendingChange={setWritePending}
          onStepChange={setDraftStep}
        />
      )}
      {selected && (
        <section
          aria-label="Invoice details"
          className="space-y-4 rounded-2xl border border-slate-800 bg-[#111b2c] p-4 sm:p-5"
        >
          <h2 className="text-lg font-semibold">
            Invoice {selected.invoiceNumber}
          </h2>
          <dl className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
            {[
              [
                'Vendor',
                selected.vendorName || selected.vendorCode || 'Unavailable',
              ],
              ['Invoice date', date(selected.invoiceDate)],
              ['Due date', date(selected.dueDate)],
              ['Total amount', money(selected.totalAmount)],
            ].map(([label, value]) => (
              <div key={label}>
                <dt className="text-slate-400">{label}</dt>
                <dd className="mt-1 font-medium">{value}</dd>
              </div>
            ))}
          </dl>
          <details className="group rounded-lg border border-slate-800 bg-slate-950/30">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-sm font-semibold text-indigo-200 focus-visible:ring-2 focus-visible:ring-indigo-300 [&::-webkit-details-marker]:hidden">
              Source details and GL distributions
              <ChevronDown className="size-4 transition-transform group-open:rotate-180" aria-hidden="true" />
            </summary>
            <div className="space-y-3 border-t border-slate-800 p-3">
              <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
                {[
                  ['Vendor code', selected.vendorCode || 'Unavailable'],
                  ['Bookworks record ID', String(selected.id)],
                  ['Posting status', status(selected.posted)],
                  ['Discount date', date(selected.discountDate)],
                  ['Description', selected.description || '—'],
                ].map(([label, value]) => (
                  <div key={label}>
                    <dt className="text-slate-400">{label}</dt>
                    <dd className="mt-1 text-slate-200">{value}</dd>
                  </div>
                ))}
              </dl>
          {selected.distributions.length ? (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>GL account</TableHead>
                    <TableHead>Cost center</TableHead>
                    <TableHead>Debit / Credit</TableHead>
                    <TableHead>Description</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {selected.distributions.map((line, index) => (
                    <TableRow key={index}>
                      <TableCell>{line.glAccountCode || '—'}</TableCell>
                      <TableCell>{line.costCenterCode || '—'}</TableCell>
                      <TableCell>{line.debitOrCredit || '—'}</TableCell>
                      <TableCell>{line.description || '—'}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {money(line.amount)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              No GL distributions returned for this invoice.
            </p>
          )}
            </div>
          </details>
        </section>
      )}
    </div>
  )
}
