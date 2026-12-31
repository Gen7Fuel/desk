import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ArCustomerLink, SageCustomerRef } from '@/lib/ar-customer-link'
import { apiFetch } from '@/lib/api'
import { can } from '@/lib/permissions'
import { getArCustomers } from '@/lib/ar-customer-api'
import { buildResolver } from '@/lib/ar-customer-link'
import { comparableName, kardpollCustomerName } from '@/lib/ar-customer-match'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'

async function fetchAllSageCustomers(
  sageToken: string,
): Promise<Array<SageCustomerRef>> {
  const res = await apiFetch('/api/sage/customers', {
    headers: { 'X-Sage-Token': sageToken },
  })
  if (!res.ok) throw new Error('Failed to load Sage customers')
  const data = (await res.json()) as { 'ia::result'?: Array<SageCustomerRef> }
  return data['ia::result'] ?? []
}

async function fetchLinks(): Promise<Array<ArCustomerLink>> {
  const res = await apiFetch('/api/sage/ar-links')
  if (!res.ok) throw new Error('Failed to load customer links')
  return ((await res.json()) as { links: Array<ArCustomerLink> }).links
}

interface NewLink {
  name: string
  csoCustomerId: string
  sageCustomerId: string
  sageCustomerName: string
}

// Everything needed to decide which customer a sale belongs to.
export function useArCustomerLinks(sageToken: string | null) {
  const queryClient = useQueryClient()
  const customers = useQuery({
    queryKey: ['sage-customers-all'],
    queryFn: () => fetchAllSageCustomers(sageToken!),
    enabled: !!sageToken,
  })
  const links = useQuery({ queryKey: ['ar-links'], queryFn: fetchLinks })
  const hub = useQuery({
    queryKey: ['hub-ar-customers'],
    queryFn: getArCustomers,
  })
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: ['ar-links'] })

  const save = useMutation({
    mutationFn: async (newLinks: Array<NewLink>) => {
      const res = await apiFetch('/api/sage/ar-links', {
        method: 'PUT',
        body: JSON.stringify({ links: newLinks }),
      })
      if (!res.ok) throw new Error('Could not save the customer link.')
    },
    onSuccess: refresh,
  })
  const remove = useMutation({
    mutationFn: async (id: string) => {
      const res = await apiFetch(`/api/sage/ar-links/${id}`, {
        method: 'DELETE',
      })
      if (!res.ok) throw new Error('Could not remove the customer link.')
    },
    onSuccess: refresh,
  })

  const ready = !!customers.data && !!links.data && !!hub.data
  return {
    ready,
    failed: customers.isError || links.isError || hub.isError,
    customers: customers.data ?? [],
    links: links.data ?? [],
    hubCustomers: hub.data ?? [],
    resolve: buildResolver(
      customers.data ?? [],
      links.data ?? [],
      hub.data ?? [],
    ),
    save,
    remove,
  }
}

export type ArLinks = ReturnType<typeof useArCustomerLinks>

export interface WeekSale {
  name: string | null
  source: 'PO' | 'Kardpoll'
  amount: number
}

// Ticking only marks a customer; nothing is saved until Done, so a misclick can
// be changed first. Closing without Done saves nothing.
function LinkPicker({
  name,
  customers,
  disabled,
  onDone,
}: {
  name: string
  customers: Array<SageCustomerRef>
  disabled: boolean
  onDone: (sageCustomerId: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [chosen, setChosen] = useState<SageCustomerRef | null>(null)
  const term = search.trim().toLowerCase()
  const shown = customers.filter((c) =>
    `${c.name} ${c.id}`.toLowerCase().includes(term),
  )

  function change(next: boolean) {
    setOpen(next)
    setSearch('')
    setChosen(null)
  }

  return (
    <Popover open={open} onOpenChange={change}>
      <PopoverTrigger asChild>
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          aria-label={`Link ${name}`}
        >
          Link to…
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 space-y-2 p-2">
        <Input
          aria-label="Search customers"
          placeholder="Type to search…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <div className="max-h-64 overflow-y-auto">
          {shown.map((c) => (
            <label
              key={c.id}
              className="flex cursor-pointer items-center gap-2 rounded-sm px-1 py-1 text-sm hover:bg-accent"
            >
              <input
                type="checkbox"
                checked={chosen?.id === c.id}
                onChange={(e) => setChosen(e.target.checked ? c : null)}
              />
              {c.name} ({c.id})
            </label>
          ))}
          {shown.length === 0 && (
            <p className="px-1 text-sm text-muted-foreground">
              No customers found.
            </p>
          )}
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">
            {chosen ? `Selected: ${chosen.name}` : 'Nothing selected'}
          </span>
          <Button
            size="sm"
            disabled={!chosen || disabled}
            onClick={() => {
              if (!chosen) return
              onDone(chosen.id)
              change(false)
            }}
          >
            Done
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

// Names that cannot be billed yet: this week's sales first, then the rest of
// the CStoreOffice list, so that they are linked before anyone renames them.
export function UnlinkedCustomers({
  arLinks,
  sales,
}: {
  arLinks: ArLinks
  sales: Array<WeekSale>
}) {
  const { ready, failed, customers, links, hubCustomers, resolve, save } =
    arLinks
  const [showAll, setShowAll] = useState(false)
  const canUpdate = can('hub.intacct', 'update')

  if (failed)
    return (
      <p className="text-sm text-destructive">
        Failed to load customer links, so invoices cannot be prepared.
      </p>
    )
  if (!ready) return null

  const csoIds = new Map(
    hubCustomers.map((c) => [comparableName(c.name), c.customerId]),
  )
  const byId = new Map(customers.map((c) => [c.id, c]))

  const unlinked = new Map<string, { name: string; amount: number }>()
  sales.forEach((sale) => {
    if (resolve(sale.name, sale.source)) return
    const name =
      sale.source === 'Kardpoll'
        ? kardpollCustomerName(sale.name ?? '')
        : (sale.name ?? '').trim()
    const key = comparableName(name)
    if (!key) return
    const soFar = unlinked.get(key)?.amount ?? 0
    unlinked.set(key, { name, amount: soFar + (Number(sale.amount) || 0) })
  })
  const withSales = Array.from(unlinked.values())

  // CStoreOffice records that would be lost by a rename: not saved yet.
  const saved = new Set(links.map((link) => comparableName(link.name)))
  const unsaved = hubCustomers.filter(
    // Digit-only names are spare cards, not customers.
    (c) => !/^\d*$/.test(c.name.trim()) && !saved.has(comparableName(c.name)),
  )
  const matching: Array<NewLink> = []
  const unmatched: Array<string> = []
  unsaved.forEach((c) => {
    const id = resolve(c.name, 'PO')
    if (id)
      matching.push({
        name: c.name,
        csoCustomerId: c.customerId,
        sageCustomerId: id,
        sageCustomerName: byId.get(id)?.name ?? '',
      })
    else if (!unlinked.has(comparableName(c.name))) unmatched.push(c.name)
  })

  function saveLink(name: string, sageCustomerId: string) {
    save.mutate([
      {
        name,
        csoCustomerId: csoIds.get(comparableName(name)) ?? '',
        sageCustomerId,
        sageCustomerName: byId.get(sageCustomerId)?.name ?? '',
      },
    ])
  }

  const row = (name: string, amount?: number) => (
    <div key={name} className="flex flex-wrap items-center gap-2 text-sm">
      <span className="w-72">{name}</span>
      <span className="w-24">
        {amount === undefined ? '' : `$${amount.toFixed(2)}`}
      </span>
      {canUpdate && (
        <LinkPicker
          name={name}
          customers={customers}
          disabled={save.isPending}
          onDone={(id) => saveLink(name, id)}
        />
      )}
    </div>
  )

  return (
    <div className="space-y-2">
      {withSales.length > 0 && (
        <div className="space-y-1 rounded-md border border-amber-500 p-3">
          <p className="text-sm font-medium">
            Sales this week that are not on any customer&apos;s invoice
          </p>
          {withSales.map((s) => row(s.name, s.amount))}
        </div>
      )}
      {canUpdate && matching.length > 0 && (
        <Button
          size="sm"
          variant="outline"
          disabled={save.isPending}
          onClick={() => save.mutate(matching)}
        >
          Save links for {matching.length} matching names
        </Button>
      )}
      {unmatched.length > 0 && (
        <div className="space-y-1">
          <button
            type="button"
            className="text-sm underline"
            onClick={() => setShowAll((open) => !open)}
          >
            {unmatched.length} other CStoreOffice names have no link
          </button>
          {showAll && unmatched.map((name) => row(name))}
        </div>
      )}
      {save.isError && (
        <p className="text-sm text-destructive">{save.error.message}</p>
      )}
    </div>
  )
}

// The names billed to one customer through a saved link, with a way to undo.
export function LinkedNames({
  arLinks,
  customerId,
}: {
  arLinks: ArLinks
  customerId: string
}) {
  const mine = arLinks.links.filter((l) => l.sageCustomerId === customerId)
  if (mine.length === 0) return null
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="text-muted-foreground">Linked names:</span>
      {mine.map((l) => (
        <span key={l._id} className="rounded-md border px-2 py-0.5">
          {l.name}
          {can('hub.intacct', 'update') && (
            <button
              type="button"
              className="ml-2"
              aria-label={`Remove link for ${l.name}`}
              disabled={arLinks.remove.isPending}
              onClick={() => arLinks.remove.mutate(l._id)}
            >
              ×
            </button>
          )}
        </span>
      ))}
    </div>
  )
}
