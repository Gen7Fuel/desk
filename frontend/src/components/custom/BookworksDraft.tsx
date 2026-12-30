import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  BadgeCheck,
  ChevronDown,
  FileCheck2,
  Search,
  Users,
} from 'lucide-react'
import type {
  BookworksContext,
  BookworksEntityId,
  BookworksInvoice,
  BookworksPreview,
  IntacctVendor,
} from '@/lib/bookworks-api'
import { bookworksIntacct } from '@/lib/bookworks-api'
import { billStateLabel } from '@/lib/bookworks-bill-state'
import { inspectBookworksPdf } from '@/lib/bookworks-pdf'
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

const message = (err: unknown) =>
  err instanceof Error ? err.message : 'Request failed. Please retry.'
const money = (cents: number) =>
  (cents / 100).toLocaleString('en-CA', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })

export type BookworksDraftStep = 'vendor' | 'review' | 'create' | 'complete'

const primaryAction = 'bg-indigo-400 font-semibold text-slate-950 hover:bg-indigo-300 focus-visible:ring-indigo-300'
const secondaryAction = 'border-slate-600 bg-slate-950/30 text-slate-200 hover:bg-slate-800 hover:text-white dark:border-slate-600 dark:bg-slate-950/30 dark:hover:bg-slate-800'

export function BookworksDraft({
  invoice,
  entityId,
  onWritePendingChange,
  onStepChange,
}: {
  invoice: BookworksInvoice
  entityId: BookworksEntityId
  onWritePendingChange?: (pending: boolean) => void
  onStepChange?: (step: BookworksDraftStep) => void
}) {
  const [context, setContext] = useState<BookworksContext | null>(null)
  const [vendorSearch, setVendorSearch] = useState('')
  const [vendors, setVendors] = useState<Array<IntacctVendor>>([])
  const [vendorId, setVendorId] = useState('')
  const [vendorMore, setVendorMore] = useState(false)
  const [vendorSearched, setVendorSearched] = useState(false)
  const [editingVendor, setEditingVendor] = useState(false)
  const [cogsType, setCogsType] = useState<'fuel' | 'freight'>('fuel')
  const [preview, setPreview] = useState<BookworksPreview | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [pdfNote, setPdfNote] = useState('')
  const [pdfBusy, setPdfBusy] = useState(false)
  const [pdfMismatch, setPdfMismatch] = useState(false)
  const [vendorBusy, setVendorBusy] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const mounted = useRef(true)
  const pdfVersion = useRef(0)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      pdfVersion.current++
    }
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    setBusy(true)
    bookworksIntacct
      .context(entityId, invoice.id, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return
        if (data.entityId !== entityId || (data.entry && data.entry.entityId !== entityId)) {
          setContext(null)
          setError(`Desk returned a different Intacct entity. Retry draft setup for ${entityId}.`)
          return
        }
        setContext(data)
        setVendorId(data.mapping?.vendorId || '')
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(message(err))
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false)
      })
    return () => controller.abort()
  }, [entityId, invoice.id, refresh])

  const matchesEntity = context?.entityId === entityId
  const savedVendor = context?.mapping
  const matchingVendor = !savedVendor || editingVendor
  const mappingChanged = Boolean(vendorId && vendorId !== savedVendor?.vendorId)
  // A draft that was deleted in Intacct no longer blocks: it can be created again.
  const deletedEntry =
    context?.entry?.status === 'created' && context.entry.billState === 'deleted'
      ? context.entry
      : null
  const draftDeleted = deletedEntry !== null
  const blockedEntry =
    context?.entry &&
    ['creating', 'uncertain', 'created'].includes(context.entry.status) &&
    !draftDeleted
  const canPreview =
    matchesEntity &&
    !busy &&
    !pdfBusy &&
    !pdfMismatch &&
    !blockedEntry &&
    Boolean(savedVendor) &&
    !mappingChanged &&
    !editingVendor &&
    invoice.posted === true

  const draftStep: BookworksDraftStep =
    context?.entry?.status === 'created' && !draftDeleted
      ? 'complete'
      : blockedEntry || preview
        ? 'create'
        : !matchesEntity || matchingVendor
          ? 'vendor'
          : 'review'

  useEffect(() => {
    onStepChange?.(draftStep)
  }, [draftStep, onStepChange])

  async function vendorLookup() {
    const query = vendorSearch.trim()
    if (busy || vendorBusy || query.length < 2) return
    setError('')
    setVendorSearched(false)
    setVendors([])
    setVendorMore(false)
    setVendorBusy(true)
    try {
      const data = await bookworksIntacct.vendors(entityId, query)
      if (mounted.current) {
        setVendors(data.vendors)
        setVendorMore(data.hasMore)
        setVendorSearched(true)
      }
    } catch (err) {
      if (mounted.current) setError(message(err))
    } finally {
      if (mounted.current) setVendorBusy(false)
    }
  }
  async function saveVendor() {
    if (!matchesEntity || busy || vendorBusy || !vendorId) return
    onWritePendingChange?.(true)
    setError('')
    setBusy(true)
    setPreview(null)
    setNotice('')
    try {
      const mapping = await bookworksIntacct.saveMapping(entityId, invoice.id, vendorId)
      if (mounted.current) {
        setContext((current) => (current ? { ...current, mapping } : current))
        setEditingVendor(false)
      }
    } catch (err) {
      if (mounted.current) setError(message(err))
    } finally {
      if (mounted.current) setBusy(false)
      onWritePendingChange?.(false)
    }
  }

  function changeVendor() {
    setPreview(null)
    setError('')
    setVendorSearch('')
    setVendors([])
    setVendorMore(false)
    setVendorSearched(false)
    setVendorId(savedVendor?.vendorId || '')
    setEditingVendor(true)
  }

  function cancelVendorEdit() {
    setVendorId(savedVendor?.vendorId || '')
    setError('')
    setEditingVendor(false)
  }
  async function inspect(file?: File) {
    const version = ++pdfVersion.current
    setPreview(null)
    setPdfMismatch(false)
    setPdfBusy(Boolean(file))
    if (!file) {
      setCogsType('fuel')
      setPdfNote('PDF cleared. Fuel is selected by default.')
      return
    }
    setPdfNote('Reading invoice PDF…')
    try {
      const result = await inspectBookworksPdf(file, invoice.invoiceNumber)
      if (!mounted.current || version !== pdfVersion.current) return
      if (!result.hasText) {
        setCogsType('fuel')
        setPdfNote(
          'This PDF has no readable text. Fuel remains selected; review the invoice and choose the correct account manually.',
        )
      } else if (!result.matchesInvoice) {
        setPdfMismatch(true)
        setPdfNote(
          'This PDF does not contain the selected invoice number. Choose the matching PDF or clear the upload.',
        )
      } else {
        setCogsType(result.hasLitre ? 'fuel' : 'freight')
        setPdfNote(
          result.hasLitre
            ? '“Litre” was found in the invoice text. Fuel is suggested; you can override it.'
            : 'No “litre” text was found. Freight is suggested; you can override it.',
        )
      }
    } catch (err) {
      if (mounted.current && version === pdfVersion.current) {
        setPdfMismatch(true)
        setPdfNote(message(err))
      }
    } finally {
      if (mounted.current && version === pdfVersion.current) setPdfBusy(false)
    }
  }
  async function showPreview() {
    if (!canPreview || vendorBusy) return
    setBusy(true)
    setError('')
    setNotice('')
    setPreview(null)
    try {
      const data = await bookworksIntacct.preview(entityId, invoice.id, cogsType)
      if (data.entityId !== entityId) {
        throw new Error(`Desk returned a preview for a different Intacct entity. Retry the preview for ${entityId}.`)
      }
      if (data.hstCents > 0 && !data.hstAccount) {
        throw new Error('The preview is missing the Intacct HST account. Refresh Desk and generate a new preview.')
      }
      if (mounted.current) setPreview(data)
    } catch (err) {
      if (mounted.current) setError(message(err))
    } finally {
      if (mounted.current) setBusy(false)
    }
  }
  async function createDraft() {
    if (!canPreview || vendorBusy || preview?.entityId !== entityId || preview.cogsType !== cogsType) return
    onWritePendingChange?.(true)
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await bookworksIntacct.createDraft(
        entityId,
        invoice.id,
        cogsType,
        preview.hash,
      )
      if (result.entityId !== entityId) {
        throw new Error('Intacct reported a different draft destination. Check Intacct before retrying.')
      }
      if (mounted.current) {
        setNotice(
          result.alreadyCreated && result.state !== 'draft'
            ? `Bill ${result.billKey} already exists in ${result.entityId}. Status: ${billStateLabel(result.state)}.`
            : `Draft ${result.billKey} ${result.alreadyCreated ? 'already exists' : 'created'} in ${result.entityId}. It has not been posted.`,
        )
        setContext((current) =>
          current
            ? {
                ...current,
                entry: {
                  status: 'created',
                  billKey: result.billKey,
                  entityId: result.entityId,
                  billState: result.state,
                },
              }
            : current,
        )
        setPreview(null)
      }
    } catch (err) {
      if (mounted.current) {
        setError(message(err))
        setPreview(null)
        setRefresh((value) => value + 1)
      }
    } finally {
      if (mounted.current) setBusy(false)
      onWritePendingChange?.(false)
    }
  }

  return (
    <section
      aria-label="Intacct draft"
      className="space-y-4"
    >
      {invoice.posted !== true && (
        <div role="status" className="rounded-xl border border-amber-400/25 bg-amber-400/10 p-4 text-sm text-amber-100">
          <p className="font-semibold">Posting required</p>
          <p className="mt-1">Only posted Bookworks invoices can be sent to Intacct.</p>
        </div>
      )}
      {deletedEntry && (
        <div role="status" className="rounded-xl border border-amber-400/30 bg-amber-400/10 p-4 text-sm text-amber-100">
          <p className="font-semibold">Draft deleted in Intacct</p>
          <p className="mt-1">
            Draft {deletedEntry.billKey} no longer exists in {deletedEntry.entityId}. You can preview and create the draft again.
          </p>
        </div>
      )}
      {context?.entry?.status === 'created' && !draftDeleted && (
        <div role="status" className="flex items-start gap-3 rounded-2xl border border-emerald-400/30 bg-emerald-400/10 p-5 text-emerald-100">
          <BadgeCheck className="mt-0.5 size-6 shrink-0 text-emerald-300" aria-hidden="true" />
          <div>
            <h2 className="font-semibold">{notice || 'Draft already exists'}</h2>
            <p className="mt-1 text-sm text-emerald-200/85">
              Intacct draft reference: {context.entry.billKey}
              <span className="ml-2">·</span> {context.entityId} · {billStateLabel(context.entry.billState)}
            </p>
          </div>
        </div>
      )}
      {context?.entry &&
        ['creating', 'uncertain'].includes(context.entry.status) && (
          <div role="alert" className="rounded-xl border border-amber-400/30 bg-amber-400/10 p-4 text-sm text-amber-100">
            <p className="font-semibold">Draft status needs review</p>
            <p className="mt-1">A creation attempt is in progress or its result is uncertain. Check Intacct before retrying.</p>
          </div>
        )}
      {error && (
        <p role="alert" className="rounded-xl border border-rose-400/35 bg-rose-400/10 p-3 text-sm text-rose-100">
          {error}
        </p>
      )}
      {!context && !busy && invoice.posted === true && (
        <Button
          variant="outline"
          className={secondaryAction}
          onClick={() => {
            setError('')
            setRefresh((value) => value + 1)
          }}
        >
          Retry draft setup
        </Button>
      )}
      {busy && !context && invoice.posted === true && (
        <p role="status" className="rounded-xl border border-slate-800 bg-[#111b2c] p-4 text-sm text-indigo-200">
          Loading vendor mapping…
        </p>
      )}
      {matchesEntity && !blockedEntry && invoice.posted === true && (
        <>
          {matchingVendor ? (
            <div className="space-y-4 rounded-2xl border border-indigo-400/30 bg-[#111b2c] p-4 sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <span className="rounded-lg bg-indigo-400/12 p-2 text-indigo-300">
                    <Users className="size-5" aria-hidden="true" />
                  </span>
                  <div>
                    <h2 className="font-semibold">Match the vendor</h2>
                    <p className="mt-1 text-sm text-slate-300">
                      BookWorks vendor{' '}
                      <strong className="text-slate-100">{invoice.vendorName || invoice.vendorCode}</strong>
                    </p>
                  </div>
                </div>
                <span className="rounded-full bg-cyan-400/10 px-3 py-1 text-xs font-medium text-cyan-200">
                  {context.entityId} · {context.company} · CAD
                </span>
              </div>
              <form
                className="flex flex-wrap items-end gap-3"
                onSubmit={(event) => {
                  event.preventDefault()
                  void vendorLookup()
                }}
              >
                <div className="w-full space-y-2 sm:w-80">
                  <Label htmlFor="bw-vendor-search">Intacct vendor name</Label>
                  <Input
                    id="bw-vendor-search"
                    className="h-10 border-slate-700 bg-slate-950/50 placeholder:text-slate-500"
                    placeholder="Search by vendor name"
                    value={vendorSearch}
                    maxLength={100}
                    onChange={(event) => setVendorSearch(event.target.value)}
                  />
                </div>
                <Button
                  type="submit"
                  variant={vendors.length ? 'outline' : 'default'}
                  className={vendors.length ? secondaryAction : primaryAction}
                  disabled={busy || vendorBusy || vendorSearch.trim().length < 2}
                >
                  <Search className="size-4" aria-hidden="true" />
                  {vendorBusy ? 'Searching…' : 'Find vendors'}
                </Button>
              </form>
              {vendorMore && (
                <p role="status" className="text-sm text-amber-200">
                  More vendors match. Try a more specific name.
                </p>
              )}
              {vendorSearched && !vendors.length && (
                <p role="status" className="rounded-lg border border-amber-400/20 bg-amber-400/8 p-3 text-sm text-amber-100">
                  No vendors matched. Try another name.
                </p>
              )}
              {(vendors.length > 0 || savedVendor) && (
                <div className="flex flex-wrap items-end gap-3">
                  <div className="w-full space-y-2 sm:w-80">
                    <Label htmlFor="bw-vendor">Intacct vendor</Label>
                    <select
                      id="bw-vendor"
                      value={vendorId}
                      disabled={busy || vendorBusy}
                      className="h-10 w-full rounded-lg border border-slate-700 bg-slate-950/50 px-3 text-sm text-slate-100 focus-visible:ring-2 focus-visible:ring-indigo-300"
                      onChange={(event) => {
                        setVendorId(event.target.value)
                        setPreview(null)
                        setNotice('')
                      }}
                    >
                      <option value="">Select a vendor</option>
                      {savedVendor &&
                        !vendors.some((v) => v.id === savedVendor.vendorId) && (
                          <option value={savedVendor.vendorId}>
                            {savedVendor.vendorId} — {savedVendor.vendorName}
                          </option>
                        )}
                      {vendors.map((vendor) => (
                        <option key={vendor.key} value={vendor.id}>
                          {vendor.id} — {vendor.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <Button
                    className={primaryAction}
                    disabled={busy || vendorBusy || !vendorId}
                    onClick={() => void saveVendor()}
                  >
                    {busy ? 'Saving…' : 'Save vendor mapping'}
                    <ArrowRight className="size-4" aria-hidden="true" />
                  </Button>
                </div>
              )}
              {savedVendor && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-slate-300 hover:bg-slate-800"
                  disabled={busy || vendorBusy}
                  onClick={cancelVendorEdit}
                >
                  Cancel vendor change
                </Button>
              )}
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-400/25 bg-emerald-400/8 p-3 sm:px-4">
              <div className="flex min-w-0 items-center gap-2 text-sm text-emerald-100">
                <BadgeCheck className="size-5 shrink-0 text-emerald-300" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="font-semibold">Vendor matched</p>
                  <p className="break-words text-emerald-100/85">{savedVendor.vendorId} — {savedVendor.vendorName}</p>
                </div>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className={secondaryAction}
                disabled={busy || pdfBusy}
                onClick={changeVendor}
              >
                Change vendor
              </Button>
            </div>
          )}
          {!matchingVendor && !preview && (
            <div className="space-y-4 rounded-2xl border border-indigo-400/30 bg-[#111b2c] p-4 sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <span className="rounded-lg bg-indigo-400/12 p-2 text-indigo-300">
                    <FileCheck2 className="size-5" aria-hidden="true" />
                  </span>
                  <div>
                    <h2 className="font-semibold">Set the draft coding</h2>
                    <p className="mt-1 text-sm text-slate-400">Choose a COGS account, then preview the amounts.</p>
                  </div>
                </div>
                <span className="rounded-full bg-cyan-400/10 px-3 py-1 text-xs font-medium text-cyan-200">
                  {context.entityId} · {context.company} · CAD
                </span>
              </div>
              <div className="w-full space-y-2 sm:w-64">
                <Label htmlFor="bw-cogs">COGS account</Label>
                <select
                  id="bw-cogs"
                  value={cogsType}
                  disabled={busy || pdfBusy}
                  className="h-10 w-full rounded-lg border border-slate-700 bg-slate-950/50 px-3 text-sm focus-visible:ring-2 focus-visible:ring-indigo-300"
                  onChange={(event) => {
                    setCogsType(event.target.value as 'fuel' | 'freight')
                    setPreview(null)
                  }}
                >
                  <option value="fuel">Fuel — 50200</option>
                  <option value="freight">Freight — 51050</option>
                </select>
              </div>
              <details className="group rounded-lg border border-slate-800 bg-slate-950/30">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-lg p-3 text-sm font-medium text-indigo-200 focus-visible:ring-2 focus-visible:ring-indigo-300 [&::-webkit-details-marker]:hidden">
                  Get a coding suggestion from a PDF
                  <ChevronDown className="size-4 transition-transform group-open:rotate-180" aria-hidden="true" />
                </summary>
                <div className="space-y-2 border-t border-slate-800 p-3">
                  <Label htmlFor="bw-invoice-pdf">Invoice PDF (optional)</Label>
                  <Input
                    id="bw-invoice-pdf"
                    className="max-w-md border-slate-700 bg-slate-950/50"
                    type="file"
                    accept="application/pdf,.pdf"
                    disabled={busy}
                    onChange={(event) => {
                      void inspect(event.target.files?.[0])
                      event.target.value = ''
                    }}
                  />
                  <p className="text-xs text-slate-400">Desk reads the PDF locally for coding. Invoice amounts come from BookWorks.</p>
                  {pdfNote && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="text-indigo-200 hover:bg-indigo-400/15"
                      disabled={busy}
                      onClick={() => void inspect()}
                    >
                      Clear PDF suggestion
                    </Button>
                  )}
                </div>
              </details>
              {pdfNote && (
                <p role="status" className={'text-sm ' + (pdfMismatch ? 'text-amber-200' : 'text-slate-300')}>
                  {pdfNote}
                </p>
              )}
              <Button
                className={primaryAction}
                disabled={!canPreview || vendorBusy}
                onClick={() => void showPreview()}
              >
                {busy ? 'Preparing preview…' : 'Preview draft'}
                <ArrowRight className="size-4" aria-hidden="true" />
              </Button>
            </div>
          )}
        </>
      )}
      {matchesEntity && preview?.entityId === entityId && !blockedEntry && (
        <div className="space-y-4 rounded-2xl border border-indigo-400/30 bg-[#111b2c] p-4 sm:p-5" aria-label="Draft preview">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <span className="rounded-lg bg-indigo-400/12 p-2 text-indigo-300">
                <FileCheck2 className="size-5" aria-hidden="true" />
              </span>
              <div>
                <h2 className="font-semibold">Check the draft</h2>
                <p className="mt-1 text-sm text-slate-400">Draft preview — {preview.invoiceNumber}</p>
              </div>
            </div>
            <span className="rounded-full bg-cyan-400/10 px-3 py-1 text-xs font-medium text-cyan-200">
              {preview.entityId} · {preview.company} · CAD
            </span>
          </div>
          <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-[2fr_1fr_1fr]">
            <div className="col-span-2 min-w-0 sm:col-span-1">
              <dt className="text-xs text-slate-400">Intacct vendor</dt>
              <dd className="mt-1 break-words font-medium text-slate-100">{preview.vendor.id} — {preview.vendor.name}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-400">Invoice/posting date</dt>
              <dd className="mt-1 font-medium text-slate-100">{preview.invoiceDate}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-400">Due</dt>
              <dd className="mt-1 font-medium text-slate-100">{preview.dueDate}</dd>
            </div>
          </dl>
          <div className="rounded-lg border border-slate-800 bg-slate-950/30">
            <Table className="[&_td]:whitespace-normal [&_td]:px-3 [&_th]:px-3 [&_tr]:border-slate-800">
              <TableHeader>
                <TableRow>
                  <TableHead className="text-slate-400">Account</TableHead>
                  <TableHead className="text-right text-slate-400">Debit (CAD)</TableHead>
                  <TableHead className="text-right text-slate-400">Credit (CAD)</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className="tabular-nums">
                {preview.costCents > 0 && (
                  <TableRow>
                    <TableCell>
                      COGS {preview.cogsType === 'fuel' ? 'Fuel' : 'Freight'} —{' '}
                      {preview.cogsAccount}
                    </TableCell>
                    <TableCell className="text-right">{money(preview.costCents)}</TableCell>
                    <TableCell />
                  </TableRow>
                )}
                {preview.extraLines?.map((line) => (
                  <TableRow key={line.kind}>
                    <TableCell>
                      {line.kind === 'freight' ? 'Freight' : 'Adjustment'} — {line.account}
                    </TableCell>
                    <TableCell className="text-right">{money(line.cents)}</TableCell>
                    <TableCell />
                  </TableRow>
                ))}
                <TableRow>
                  <TableCell>
                    {preview.hstAccount ? `HST — ${preview.hstAccount}` : 'HST'}
                    {!!preview.adjustmentCreditCents &&
                      ` (after ${money(preview.adjustmentCreditCents)} adjustment credit)`}
                  </TableCell>
                  <TableCell className="text-right">{money(preview.hstCents)}</TableCell>
                  <TableCell />
                </TableRow>
                <TableRow className="bg-indigo-400/10 font-semibold">
                  <TableCell>Accounts Payable — vendor default</TableCell>
                  <TableCell />
                  <TableCell className="text-right">{money(preview.totalCents)}</TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </div>
          {(preview.recordIds?.length ?? 0) > 1 && (
            <p role="status" className="text-sm text-amber-200">
              This bill combines BookWorks records{' '}
              {preview.recordIds?.map((id) => `#${id}`).join(', ')} for invoice {preview.invoiceNumber}.
            </p>
          )}
          <p className="text-sm text-slate-300">
            The draft will remain unposted for review in Intacct (
            {preview.entityId} · {preview.company}).
          </p>
          <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
            <Button
              type="button"
              variant="outline"
              className={secondaryAction}
              disabled={busy}
              onClick={() => setPreview(null)}
            >
              Change coding
            </Button>
            <Button
              className={'h-auto min-h-9 whitespace-normal ' + primaryAction}
              disabled={
                !canPreview || vendorBusy || cogsType !== preview.cogsType
              }
              onClick={() => void createDraft()}
            >
              {busy
                ? 'Creating…'
                : entityId === 'A210'
                  ? 'Create draft in production Intacct'
                  : 'Create draft in Intacct'}
              <ArrowRight className="size-4" aria-hidden="true" />
            </Button>
          </div>
        </div>
      )}
    </section>
  )
}
