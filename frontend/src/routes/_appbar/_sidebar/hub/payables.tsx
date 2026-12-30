import { createFileRoute, redirect } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import {
  CalendarIcon,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Eye,
  FileDown,
  RefreshCw,
  Trash2,
} from 'lucide-react'
import { format, parseISO } from 'date-fns'
import { pdf } from '@react-pdf/renderer'
import type { VendorTag } from '@/lib/payable-vendor-tags'
import PayablePDF from '@/components/custom/PayablePDF'
import VendorTagDialog from '@/components/custom/VendorTagDialog'
import { can, getTokenPayload } from '@/lib/permissions'
import { createLog } from '@/lib/log-api'
import { fetchVendorTags, vendorNameKey } from '@/lib/payable-vendor-tags'
import { getPayablePaymentMethods } from '@/lib/payable-payment-methods'
import {
  CASH_VENDOR_ID,
  buildPayableBillNumber,
  createPayableIntacctEntry,
  storePayableSageBill,
} from '@/lib/payable-intacct'
import { SitePicker } from '@/components/custom/SitePicker'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Calendar } from '@/components/ui/calendar'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { cn } from '@/lib/utils'

export const Route = createFileRoute('/_appbar/_sidebar/hub/payables')({
  component: RouteComponent,
  beforeLoad: () => {
    if (typeof window !== 'undefined' && !can('hub.payables', 'read')) {
      throw redirect({ to: '/' })
    }
  },
})

interface Payable {
  _id: string
  vendorName: string
  location: {
    _id: string
    stationName: string
    csoCode: string
  }
  notes: string
  paymentMethod: string
  amount: number
  images: Array<string>
  createdAt: string
  date?: string
  requestInvoice?: boolean
  sageBill?: { key?: string }
}

const HUB = 'https://app.gen7fuel.com'

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  safe: 'Safe',
  till: 'Till',
  bank: 'Bank',
  cheque: 'Cheque',
  on_account: 'On Account',
  other: 'Other',
}

function todayIso(): string {
  return new Date().toISOString().split('T')[0]
}

function getExternalToken(): string {
  const payload = getTokenPayload() as { externalToken?: string } | null
  return payload?.externalToken ?? ''
}

function toLocalDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-CA')
}

function payableDateStr(payable: Pick<Payable, 'date' | 'createdAt'>): string {
  return payable.date || toLocalDate(payable.createdAt)
}

function ymdToLocalDate(ymd: string): Date {
  const [y, m, d] = ymd.split('-').map(Number)
  return new Date(y, (m || 1) - 1, d || 1)
}

type SafesheetEntry = { _id: string; date: string; description: string }

async function findSafesheetEntry(
  site: string,
  dateStr: string,
  vendorName: string,
): Promise<SafesheetEntry | null> {
  try {
    const res = await fetch(
      `${HUB}/api/safesheets/site/${encodeURIComponent(site)}?from=${dateStr}&to=${dateStr}`,
      { headers: { Authorization: `Bearer ${getExternalToken()}` } },
    )
    if (!res.ok) return null
    const data: { entries?: Array<SafesheetEntry> } = await res.json()
    return (
      (data.entries ?? []).find(
        (e) =>
          e.description === `Payout - ${vendorName}` &&
          toLocalDate(e.date) === dateStr,
      ) ?? null
    )
  } catch {
    return null
  }
}

async function createSafesheetEntry(
  site: string,
  isoDate: string,
  vendorName: string,
  amount: number,
  payableId: string,
): Promise<void> {
  try {
    await fetch(
      `${HUB}/api/safesheets/site/${encodeURIComponent(site)}/entries`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${getExternalToken()}`,
        },
        body: JSON.stringify({
          date: isoDate,
          description: `Payout - ${vendorName}`,
          cashExpenseOut: amount,
          payableId,
        }),
      },
    )
  } catch (err) {
    console.error('Safesheet create failed:', err)
  }
}

async function updateSafesheetEntry(
  site: string,
  entryId: string,
  changes: Record<string, unknown>,
): Promise<void> {
  try {
    await fetch(
      `${HUB}/api/safesheets/site/${encodeURIComponent(site)}/entries/${entryId}`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${getExternalToken()}`,
        },
        body: JSON.stringify(changes),
      },
    )
  } catch (err) {
    console.error('Safesheet update failed:', err)
  }
}

async function deleteSafesheetEntry(
  site: string,
  entryId: string,
): Promise<void> {
  try {
    await fetch(
      `${HUB}/api/safesheets/site/${encodeURIComponent(site)}/entries/${entryId}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${getExternalToken()}` },
      },
    )
  } catch (err) {
    console.error('Safesheet delete failed:', err)
  }
}

function PayableDateCell({
  payable,
  onUpdate,
}: {
  payable: Payable
  onUpdate: (newVal: string) => void
}) {
  const [selected, setSelected] = useState(
    payable.date ? ymdToLocalDate(payable.date) : new Date(payable.createdAt),
  )

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button className="w-full cursor-pointer rounded px-1 text-left hover:bg-muted/50">
          {payable.date ||
            new Date(payable.createdAt).toLocaleDateString('en-CA')}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="start">
        <Calendar
          mode="single"
          selected={selected}
          onSelect={(date) => {
            if (date) {
              setSelected(date)
              onUpdate(format(date, 'yyyy-MM-dd'))
            }
          }}
          initialFocus
        />
      </PopoverContent>
    </Popover>
  )
}

function RouteComponent() {
  const [from, setFrom] = useState(todayIso())
  const [to, setTo] = useState(todayIso())
  const [site, setSite] = useState('Rankin')
  const [payables, setPayables] = useState<Array<Payable>>([])
  const [loading, setLoading] = useState(false)
  const [editingCell, setEditingCell] = useState<{
    id: string
    field: 'vendorName' | 'amount' | 'paymentMethod'
  } | null>(null)
  const [editValue, setEditValue] = useState<string>('')
  // Intacct vendor tags, keyed by normalized payable vendor name.
  const [vendorTags, setVendorTags] = useState<
    Record<string, VendorTag | undefined>
  >({})
  const [tagDialogFor, setTagDialogFor] = useState<string | null>(null)
  // "Create Intacct Entry" progress per payable id.
  const [intacctState, setIntacctState] = useState<
    Record<string, { busy: boolean; error?: string } | undefined>
  >({})

  useEffect(() => {
    fetchVendorTags()
      .then((tags) =>
        setVendorTags(Object.fromEntries(tags.map((t) => [t.nameKey, t]))),
      )
      .catch((err: unknown) => console.error('Vendor tags:', err))
  }, [])
  const [imageModal, setImageModal] = useState<{
    isOpen: boolean
    images: Array<string>
    currentIndex: number
    payableId: string
  }>({ isOpen: false, images: [], currentIndex: 0, payableId: '' })

  const fetchPayables = async () => {
    if (!from || !to || !site) return
    setLoading(true)
    try {
      const token = getExternalToken()

      const locRes = await fetch(`${HUB}/api/locations`, {
        headers: { Authorization: `Bearer ${token}` },
      })
      const locations: Array<{
        _id: string
        stationName: string
        site?: string
      }> = await locRes.json()
      const selected = locations.find((l) => (l.site ?? l.stationName) === site)
      if (!selected) {
        setPayables([])
        return
      }

      const params = new URLSearchParams({
        location: selected._id,
        from,
        to,
      })

      const res = await fetch(`${HUB}/api/payables?${params}`, {
        headers: {
          Authorization: `Bearer ${token}`,
          'X-Required-Permission': 'payables',
        },
      })
      const data: unknown = await res.json()
      setPayables(Array.isArray(data) ? data : [])
    } catch {
      setPayables([])
    } finally {
      setLoading(false)
    }
  }

  const deletePayable = async (payable: Payable) => {
    if (
      !window.confirm(
        `Delete payable entry for ${payable.vendorName}? This cannot be undone.`,
      )
    )
      return
    try {
      const token = getExternalToken()
      const res = await fetch(`${HUB}/api/payables/${payable._id}`, {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${token}`,
          'X-Required-Permission': 'payables',
        },
      })
      if (res.ok) {
        void createLog({
          app: 'hub.payables',
          action: 'delete',
          entityId: payable._id,
          entitySnapshot: payable,
          severity: 'warning',
        })
        setPayables((prev) => prev.filter((p) => p._id !== payable._id))
      }
    } catch (err) {
      console.error('Delete failed:', err)
    }
  }

  const updatePayable = async (
    id: string,
    field: 'vendorName' | 'amount' | 'paymentMethod',
    value: string,
  ) => {
    if (!editingCell) return

    const currentPayable = payables.find((p) => p._id === id)
    if (!currentPayable) {
      setEditingCell(null)
      return
    }

    let isChanged = false
    if (field === 'amount') {
      isChanged = currentPayable.amount !== parseFloat(value)
    } else {
      isChanged =
        (currentPayable as Record<string, any>)[field as string] !== value
    }

    if (!isChanged) {
      setEditingCell(null)
      return
    }

    try {
      const token = getExternalToken()
      const body: Record<string, unknown> = {}

      if (field === 'amount') {
        body.amount = parseFloat(value)
      } else {
        body[field] = value
      }

      const res = await fetch(`${HUB}/api/payables/${id}`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'X-Required-Permission': 'payables',
        },
        body: JSON.stringify(body),
      })

      if (res.ok) {
        void createLog({
          app: 'hub.payables',
          action: 'edit',
          entityId: id,
          field,
          oldValue:
            field === 'amount'
              ? currentPayable.amount
              : (currentPayable as Record<string, unknown>)[field as string],
          newValue: field === 'amount' ? parseFloat(value) : value,
        })
        setPayables((prev) =>
          prev.map((p) =>
            p._id === id
              ? {
                  ...p,
                  [field]: field === 'amount' ? parseFloat(value) : value,
                }
              : p,
          ),
        )

        // Sync safesheet
        const stationName = currentPayable.location.stationName
        const dateStr = payableDateStr(currentPayable)

        if (field === 'paymentMethod') {
          const oldMethod = currentPayable.paymentMethod
          if (oldMethod !== 'safe' && value === 'safe') {
            void createSafesheetEntry(
              stationName,
              dateStr,
              currentPayable.vendorName,
              currentPayable.amount,
              currentPayable._id,
            )
          } else if (oldMethod === 'safe' && value !== 'safe') {
            void (async () => {
              const entry = await findSafesheetEntry(
                stationName,
                dateStr,
                currentPayable.vendorName,
              )
              if (entry) {
                // Strip the payableId link first — Hub's safesheet-entry delete
                // now cascade-deletes the linked payable, but here the payable
                // is being kept (just reclassified), only the stale ledger row
                // should go.
                await updateSafesheetEntry(stationName, entry._id, {
                  payableId: null,
                })
                await deleteSafesheetEntry(stationName, entry._id)
              }
            })()
          }
        } else if (
          field === 'amount' &&
          currentPayable.paymentMethod === 'safe'
        ) {
          void (async () => {
            const entry = await findSafesheetEntry(
              stationName,
              dateStr,
              currentPayable.vendorName,
            )
            if (entry)
              await updateSafesheetEntry(stationName, entry._id, {
                cashExpenseOut: parseFloat(value),
              })
          })()
        } else if (
          field === 'vendorName' &&
          currentPayable.paymentMethod === 'safe'
        ) {
          void (async () => {
            const entry = await findSafesheetEntry(
              stationName,
              dateStr,
              currentPayable.vendorName,
            )
            if (entry)
              await updateSafesheetEntry(stationName, entry._id, {
                description: `Payout - ${value}`,
              })
          })()
        }
      }
    } catch (err) {
      console.error('Update failed:', err)
    } finally {
      setEditingCell(null)
    }
  }

  useEffect(() => {
    void fetchPayables()
  }, [from, to, site])

  const viewImages = (payable: Payable) => {
    if (payable.images.length === 0) return
    setImageModal({
      isOpen: true,
      images: payable.images,
      currentIndex: 0,
      payableId: payable._id,
    })
  }

  const closeModal = () =>
    setImageModal({ isOpen: false, images: [], currentIndex: 0, payableId: '' })

  const requestInvoice = async (payableId: string) => {
    try {
      const token = getExternalToken()
      const res = await fetch(`${HUB}/api/payables/${payableId}`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'X-Required-Permission': 'payables',
        },
        body: JSON.stringify({ requestInvoice: true }),
      })
      if (res.ok) {
        setPayables((prev) =>
          prev.map((p) =>
            p._id === payableId ? { ...p, requestInvoice: true } : p,
          ),
        )
      }
    } catch (err) {
      console.error('Request invoice failed:', err)
    }
  }

  const nextImage = () =>
    setImageModal((prev) => ({
      ...prev,
      currentIndex: (prev.currentIndex + 1) % prev.images.length,
    }))

  const prevImage = () =>
    setImageModal((prev) => ({
      ...prev,
      currentIndex:
        prev.currentIndex === 0
          ? prev.images.length - 1
          : prev.currentIndex - 1,
    }))

  const totalAmount = payables.reduce((sum, p) => sum + p.amount, 0)

  const fetchImageDataUri = async (filename: string): Promise<string> => {
    try {
      const resp = await fetch(
        `${HUB}/cdn/download/${encodeURIComponent(filename)}`,
      )
      if (!resp.ok) return ''
      const blob = await resp.blob()
      const reader = new FileReader()
      return await new Promise<string>((resolve, reject) => {
        reader.onerror = () => reject(reader.error)
        reader.onload = () => resolve(String(reader.result))
        reader.readAsDataURL(blob)
      })
    } catch {
      return ''
    }
  }

  const createIntacctEntry = async (payable: Payable) => {
    const date = payableDateStr(payable)
    const tag = vendorTags[vendorNameKey(payable.vendorName)]
    const supplier = tag
      ? `${tag.sageVendorId} – ${tag.sageVendorName}`
      : `Cash Vendor (${CASH_VENDOR_ID}) – this vendor isn't tagged`

    const ok = window.confirm(
      [
        'Create a DRAFT AP entry in Intacct?',
        '',
        `Supplier: ${supplier}`,
        `Invoice number: ${buildPayableBillNumber(payable.vendorName, date)}`,
        `Store Safe: -$${payable.amount.toFixed(2)}`,
        `Photos attached: ${payable.images.length}`,
        '',
        'Only the Store Safe line is created. Add the expense line in Intacct yourself.',
        'If this entry is already in Intacct, it is linked here instead of created again.',
      ].join('\n'),
    )
    if (!ok) return

    setIntacctState((prev) => ({ ...prev, [payable._id]: { busy: true } }))
    try {
      const photos = (
        await Promise.all(payable.images.map((f) => fetchImageDataUri(f)))
      ).filter(Boolean)
      const { key, alreadyExisted } = await createPayableIntacctEntry({
        site,
        vendorName: payable.vendorName,
        date,
        amount: payable.amount,
        notes: payable.notes,
        taggedVendorId: tag?.sageVendorId,
        photoDataUris: photos,
      })
      try {
        await storePayableSageBill(payable._id, key)
      } catch (err) {
        // The entry exists in Intacct; make that clear so nobody creates a second one.
        throw new Error(
          `${alreadyExisted ? 'Found in Intacct' : 'Created in Intacct'} (bill ${key}) but could not be saved in Hub: ${err instanceof Error ? err.message : 'unknown error'}. ${alreadyExisted ? 'Try again once Hub is updated.' : 'Do NOT create it again.'}`,
        )
      }
      setPayables((prev) =>
        prev.map((p) =>
          p._id === payable._id ? { ...p, sageBill: { key } } : p,
        ),
      )
      setIntacctState((prev) => ({ ...prev, [payable._id]: undefined }))
    } catch (err) {
      setIntacctState((prev) => ({
        ...prev,
        [payable._id]: {
          busy: false,
          error:
            err instanceof Error ? err.message : 'Failed to create the entry',
        },
      }))
    }
  }

  const generatePDF = async (payable: Payable) => {
    try {
      const imageDataUris: Array<string> = []
      for (const img of payable.images) {
        const uri = await fetchImageDataUri(img)
        if (uri) imageDataUris.push(uri)
      }

      const doc = <PayablePDF payable={payable} imageDataUris={imageDataUris} />
      const instance = pdf(<></>)
      instance.updateContainer(doc)
      const blob = await instance.toBlob()
      const url = URL.createObjectURL(blob)
      window.open(url)
    } catch (e) {
      console.error('Payable PDF generation error', e)
    }
  }

  return (
    <div className="flex h-full flex-col gap-6 overflow-auto p-6">
      <div>
        <h2 className="text-2xl font-semibold">Payables</h2>
      </div>

      <div className="flex flex-wrap items-end gap-4">
        <div className="flex flex-col gap-1">
          <span className="text-xs uppercase tracking-wide text-muted-foreground">
            From
          </span>
          <Popover>
            <PopoverTrigger asChild>
              <Button
                variant="outline"
                className={cn(
                  'w-[180px] justify-start text-left font-normal',
                  !from && 'text-muted-foreground',
                )}
              >
                <CalendarIcon className="mr-2 h-4 w-4" />
                {from ? (
                  format(parseISO(from), 'MMM d, yyyy')
                ) : (
                  <span>Pick a date</span>
                )}
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-auto p-0" align="start">
              <Calendar
                mode="single"
                selected={from ? parseISO(from) : undefined}
                onSelect={(date) =>
                  setFrom(date ? format(date, 'yyyy-MM-dd') : '')
                }
                initialFocus
              />
            </PopoverContent>
          </Popover>
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-xs uppercase tracking-wide text-muted-foreground">
            To
          </span>
          <Popover>
            <PopoverTrigger asChild>
              <Button
                variant="outline"
                className={cn(
                  'w-[180px] justify-start text-left font-normal',
                  !to && 'text-muted-foreground',
                )}
              >
                <CalendarIcon className="mr-2 h-4 w-4" />
                {to ? (
                  format(parseISO(to), 'MMM d, yyyy')
                ) : (
                  <span>Pick a date</span>
                )}
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-auto p-0" align="start">
              <Calendar
                mode="single"
                selected={to ? parseISO(to) : undefined}
                onSelect={(date) =>
                  setTo(date ? format(date, 'yyyy-MM-dd') : '')
                }
                initialFocus
              />
            </PopoverContent>
          </Popover>
        </div>
        <SitePicker value={site} onValueChange={setSite} />
      </div>

      <div className="flex justify-between rounded-md bg-muted/50 px-4 py-3 text-sm font-medium">
        <span>Total Entries: {payables.length}</span>
        <span>Total Amount: ${totalAmount.toFixed(2)}</span>
      </div>

      {loading ? (
        <div className="flex flex-1 items-center justify-center text-muted-foreground">
          Loading…
        </div>
      ) : (
        <div className="overflow-auto rounded-md border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50">
              <tr>
                <th className="px-4 py-2 text-left font-medium">Date</th>
                <th className="px-4 py-2 text-left font-medium">Vendor</th>
                <th className="px-4 py-2 text-left font-medium">
                  Payment Method
                </th>
                <th className="px-4 py-2 text-right font-medium">Amount</th>
                <th className="px-4 py-2 text-center font-medium">Images</th>
                <th className="px-4 py-2 text-left font-medium">Intacct</th>
                <th className="px-4 py-2 text-center font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {payables.length > 0 ? (
                payables.map((payable) => (
                  <tr key={payable._id} className="border-t hover:bg-muted/30">
                    <td className="px-4 py-2">
                      <PayableDateCell
                        payable={payable}
                        onUpdate={(newVal) => {
                          void (async () => {
                            try {
                              const token = getExternalToken()
                              const body = { date: newVal }
                              const res = await fetch(
                                `${HUB}/api/payables/${payable._id}`,
                                {
                                  method: 'PUT',
                                  headers: {
                                    Authorization: `Bearer ${token}`,
                                    'Content-Type': 'application/json',
                                    'X-Required-Permission': 'payables',
                                  },
                                  body: JSON.stringify(body),
                                },
                              )
                              if (res.ok) {
                                void createLog({
                                  app: 'hub.payables',
                                  action: 'edit',
                                  entityId: payable._id,
                                  field: 'date',
                                  oldValue: payableDateStr(payable),
                                  newValue: newVal,
                                })
                                setPayables((prev) =>
                                  prev.map((p) =>
                                    p._id === payable._id
                                      ? { ...p, date: newVal }
                                      : p,
                                  ),
                                )
                                if (payable.paymentMethod === 'safe') {
                                  const stationName =
                                    payable.location.stationName
                                  const oldDateStr = payableDateStr(payable)
                                  void (async () => {
                                    const entry = await findSafesheetEntry(
                                      stationName,
                                      oldDateStr,
                                      payable.vendorName,
                                    )
                                    if (entry)
                                      await updateSafesheetEntry(
                                        stationName,
                                        entry._id,
                                        {
                                          date: `${newVal}T12:00:00.000Z`,
                                        },
                                      )
                                  })()
                                }
                              }
                            } catch (err) {
                              console.error('Update failed:', err)
                            }
                          })()
                        }}
                      />
                    </td>
                    <td
                      className="cursor-pointer px-4 py-2"
                      onDoubleClick={() => {
                        setEditingCell({ id: payable._id, field: 'vendorName' })
                        setEditValue(payable.vendorName)
                      }}
                    >
                      {editingCell?.id === payable._id &&
                      editingCell.field === 'vendorName' ? (
                        <input
                          autoFocus
                          type="text"
                          value={editValue}
                          onChange={(e) => setEditValue(e.target.value)}
                          onBlur={() =>
                            updatePayable(payable._id, 'vendorName', editValue)
                          }
                          onKeyDown={(e) => {
                            if (e.key === 'Enter')
                              updatePayable(
                                payable._id,
                                'vendorName',
                                editValue,
                              )
                            if (e.key === 'Escape') setEditingCell(null)
                          }}
                          className="w-full rounded border bg-background px-1"
                        />
                      ) : (
                        <span className="flex items-center gap-2">
                          {payable.vendorName}
                          {(() => {
                            const tag =
                              vendorTags[vendorNameKey(payable.vendorName)]
                            return (
                              <button
                                type="button"
                                title={
                                  tag
                                    ? `${tag.sageVendorName} — click to change`
                                    : 'Tag with an Intacct vendor'
                                }
                                onClick={(e) => {
                                  e.stopPropagation()
                                  setTagDialogFor(payable.vendorName)
                                }}
                                onDoubleClick={(e) => e.stopPropagation()}
                                className={cn(
                                  'rounded px-1.5 py-0.5 text-xs font-medium',
                                  tag
                                    ? 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200'
                                    : 'border border-dashed text-muted-foreground hover:bg-accent',
                                )}
                              >
                                {tag ? tag.sageVendorId : '+ Tag'}
                              </button>
                            )
                          })()}
                        </span>
                      )}
                    </td>
                    <td
                      className="cursor-pointer px-4 py-2"
                      onDoubleClick={() => {
                        setEditingCell({
                          id: payable._id,
                          field: 'paymentMethod',
                        })
                        const methods = getPayablePaymentMethods(
                          payable.vendorName,
                        )
                        setEditValue(
                          methods.includes(payable.paymentMethod)
                            ? payable.paymentMethod
                            : '',
                        )
                      }}
                    >
                      {editingCell?.id === payable._id &&
                      editingCell.field === 'paymentMethod' ? (
                        <select
                          autoFocus
                          value={editValue}
                          onChange={(e) =>
                            void updatePayable(
                              payable._id,
                              'paymentMethod',
                              e.target.value,
                            )
                          }
                          onBlur={() => setEditingCell(null)}
                          className="rounded border bg-background px-1 text-sm"
                        >
                          <option value="" disabled hidden>
                            Select payment method
                          </option>
                          {getPayablePaymentMethods(payable.vendorName).map(
                            (method) => (
                              <option key={method} value={method}>
                                {PAYMENT_METHOD_LABELS[method]}
                              </option>
                            ),
                          )}
                        </select>
                      ) : (
                        (PAYMENT_METHOD_LABELS[payable.paymentMethod] ??
                        payable.paymentMethod)
                      )}
                    </td>
                    <td
                      className="cursor-pointer px-4 py-2 text-right"
                      onDoubleClick={() => {
                        setEditingCell({ id: payable._id, field: 'amount' })
                        setEditValue(payable.amount.toString())
                      }}
                    >
                      {editingCell?.id === payable._id &&
                      editingCell.field === 'amount' ? (
                        <input
                          autoFocus
                          type="text"
                          inputMode="decimal"
                          value={editValue}
                          onChange={(e) => {
                            // Only allow numbers and one decimal point
                            const val = e.target.value
                            if (val === '' || /^\d*\.?\d*$/.test(val)) {
                              setEditValue(val)
                            }
                          }}
                          onBlur={() =>
                            updatePayable(payable._id, 'amount', editValue)
                          }
                          onKeyDown={(e) => {
                            if (e.key === 'Enter')
                              updatePayable(payable._id, 'amount', editValue)
                            if (e.key === 'Escape') setEditingCell(null)
                          }}
                          className="w-full rounded border bg-background px-1 text-right"
                        />
                      ) : (
                        `$${payable.amount.toFixed(2)}`
                      )}
                    </td>
                    <td className="px-4 py-2 text-center">
                      {payable.images.length}
                    </td>
                    <td className="px-4 py-2">
                      {payable.sageBill?.key ? (
                        <span className="text-xs text-emerald-700">
                          Intacct entry created (#{payable.sageBill.key})
                        </span>
                      ) : payable.paymentMethod === 'safe' ? (
                        <div className="flex flex-col gap-1">
                          <button
                            type="button"
                            disabled={intacctState[payable._id]?.busy}
                            onClick={() => void createIntacctEntry(payable)}
                            className="w-fit text-left text-sm text-primary underline-offset-2 hover:underline disabled:opacity-50"
                          >
                            {intacctState[payable._id]?.busy
                              ? 'Creating…'
                              : 'Create Intacct Entry'}
                          </button>
                          {intacctState[payable._id]?.error && (
                            <span className="max-w-xs text-xs text-destructive">
                              {intacctState[payable._id]?.error}
                            </span>
                          )}
                        </div>
                      ) : null}
                    </td>
                    <td className="px-4 py-2 text-center">
                      <div className="flex items-center justify-center gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => viewImages(payable)}
                          disabled={payable.images.length === 0}
                          title="View Images"
                        >
                          <Eye className="h-4 w-4" />
                        </Button>
                        {payable.requestInvoice && (
                          <RefreshCw
                            className="h-4 w-4 text-muted-foreground"
                            title="Invoice requested"
                          />
                        )}
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => void generatePDF(payable)}
                          title="Download PDF"
                        >
                          <FileDown className="h-4 w-4" />
                        </Button>
                        {can('hub.payables', 'delete') && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="text-destructive hover:bg-destructive/10"
                            onClick={() => void deletePayable(payable)}
                            title="Delete Entry"
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td
                    colSpan={7}
                    className="px-4 py-8 text-center text-muted-foreground"
                  >
                    No payables found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      <VendorTagDialog
        vendorName={tagDialogFor}
        currentId={
          tagDialogFor
            ? vendorTags[vendorNameKey(tagDialogFor)]?.sageVendorId
            : undefined
        }
        onClose={() => setTagDialogFor(null)}
        onTagged={(tag) =>
          setVendorTags((prev) => ({ ...prev, [tag.nameKey]: tag }))
        }
      />

      <Dialog open={imageModal.isOpen} onOpenChange={closeModal}>
        <DialogContent className="max-w-4xl">
          <DialogHeader>
            <DialogTitle>
              Image {imageModal.currentIndex + 1} of {imageModal.images.length}
            </DialogTitle>
          </DialogHeader>
          <div className="flex flex-col items-center gap-4">
            <div className="flex h-[60vh] w-full items-center justify-center overflow-hidden rounded-md bg-muted">
              <img
                src={`${HUB}/cdn/download/${imageModal.images[imageModal.currentIndex]}`}
                alt={`Payable document ${imageModal.currentIndex + 1}`}
                className="max-h-full max-w-full object-contain"
              />
            </div>
            {imageModal.images.length > 1 && (
              <div className="flex items-center gap-4">
                <Button onClick={prevImage} variant="outline" size="sm">
                  <ChevronLeft className="h-4 w-4" />
                  Previous
                </Button>
                <span className="text-sm text-muted-foreground">
                  {imageModal.currentIndex + 1} / {imageModal.images.length}
                </span>
                <Button onClick={nextImage} variant="outline" size="sm">
                  Next
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            )}
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  window.open(
                    `${HUB}/cdn/download/${imageModal.images[imageModal.currentIndex]}`,
                    '_blank',
                  )
                }
              >
                <ExternalLink className="mr-1 h-4 w-4" />
                Open in New Tab
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={
                  payables.find((p) => p._id === imageModal.payableId)
                    ?.requestInvoice === true
                }
                onClick={() => void requestInvoice(imageModal.payableId)}
              >
                <RefreshCw className="mr-1 h-4 w-4" />
                {payables.find((p) => p._id === imageModal.payableId)
                  ?.requestInvoice
                  ? 'Invoice Requested'
                  : 'Request Invoice'}
              </Button>
              <Button onClick={closeModal} variant="secondary" size="sm">
                Close
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
