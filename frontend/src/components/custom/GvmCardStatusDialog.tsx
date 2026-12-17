import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { FleetCard, GvmCardStatus, GvmCardStatusChange } from '@/lib/fleet-card-api'
import {
  changeGvmCardStatus,
  getGvmCardStatus,
  verifyGvmCardStatus,
} from '@/lib/fleet-card-api'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

const stateLabels: Record<GvmCardStatusChange['state'], string> = {
  queued: 'Pending',
  running: 'Checking GVM',
  verified: 'Verified in GVM',
  needs_verification: 'Needs verification',
  failed: 'Request failed',
}

function isPending(change: GvmCardStatusChange | null | undefined) {
  return change?.state === 'queued' || change?.state === 'running'
}

export function GvmCardStatusDialog({
  card,
  onClose,
}: {
  card: FleetCard
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const [confirmingDeactivate, setConfirmingDeactivate] = useState(false)
  const statusKey = ['gvm-fleet-card-status', card._id] as const
  const status = useQuery({
    queryKey: statusKey,
    queryFn: () => getGvmCardStatus(card._id),
    refetchInterval: (query) => (isPending(query.state.data) ? 3000 : false),
  })
  const action = useMutation({
    mutationFn: (target: GvmCardStatus | 'verify') =>
      target === 'verify'
        ? verifyGvmCardStatus(card._id)
        : changeGvmCardStatus(card._id, target),
    onSuccess: (result) => queryClient.setQueryData(statusKey, result),
    onError: () => void queryClient.invalidateQueries({ queryKey: statusKey }),
  })
  const latest = status.data
  const verifiedAt = latest?.state === 'verified' ? latest.verifiedAt : undefined
  const eligible = card.status === 'active' || card.status === 'inactive'
  const busy = status.isFetching || action.isPending || isPending(latest)
  const message = latest?.message?.replace(/\b(?:\d[\s-]?){15}\d\b/g, '[card number hidden]')

  useEffect(() => {
    if (verifiedAt) {
      void queryClient.invalidateQueries({ queryKey: ['fleet-cards'] })
    }
  }, [queryClient, verifiedAt])

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="w-[calc(100%-2rem)] max-w-sm">
        <DialogHeader>
          <DialogTitle>Card status in GVM</DialogTitle>
          <DialogDescription>
            {card.customerName} · Card ending in {card.fleetCardNumber.slice(-4)}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2 text-sm">
          <p>TheHub status <span className="font-medium capitalize">{card.status}</span></p>
          {status.isPending && <p role="status">Loading last GVM request…</p>}
          {latest && (
            <div role="status" className="space-y-1 rounded-md border bg-muted/40 p-3">
              <p className="font-medium">{stateLabels[latest.state]}</p>
              <p>Requested status <span className="capitalize">{latest.requestedStatus}</span></p>
              {latest.observedStatus && (
                <p>GVM status <span className="capitalize">{latest.observedStatus}</span></p>
              )}
              {verifiedAt && <p className="text-muted-foreground">{new Date(verifiedAt).toLocaleString()}</p>}
              {message && <p>{message}</p>}
            </div>
          )}
          {status.isSuccess && !latest && <p className="text-muted-foreground">No GVM status request yet.</p>}
          {!eligible && <p>Cards marked {card.status} are protected from this action.</p>}
          {status.isError && <p role="alert">{status.error.message}</p>}
          {action.isError && <p role="alert">{action.error.message}</p>}
          {action.isPending && <p role="status">Submitting request…</p>}
          {confirmingDeactivate && (
            <div role="alert" className="space-y-1 rounded-md border border-destructive/40 bg-destructive/10 p-3">
              <p className="font-medium">Are you sure you want to deactivate this card?</p>
              <p>This changes the card in GVM and may stop the driver from fuelling until it is activated again.</p>
            </div>
          )}
        </div>

        <DialogFooter>
          {confirmingDeactivate ? (
            <>
              <Button variant="outline" onClick={() => setConfirmingDeactivate(false)}>Cancel</Button>
              <Button
                variant="destructive"
                disabled={busy || !eligible || !status.isSuccess || latest?.state === 'needs_verification'}
                onClick={() => {
                  setConfirmingDeactivate(false)
                  action.mutate('inactive')
                }}
              >
                Yes, deactivate
              </Button>
            </>
          ) : status.isError ? (
            <Button variant="outline" disabled={busy} onClick={() => void status.refetch()}>Reload status</Button>
          ) : latest?.state === 'needs_verification' ? (
            <Button disabled={busy} onClick={() => action.mutate('verify')}>Check GVM again</Button>
          ) : eligible && status.isSuccess ? (
            <>
              <Button variant="outline" disabled={busy} onClick={() => setConfirmingDeactivate(true)}>Deactivate in GVM</Button>
              <Button disabled={busy} onClick={() => action.mutate('active')}>Activate in GVM</Button>
            </>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
