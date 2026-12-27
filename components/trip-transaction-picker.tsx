"use client"

import { useLayoutEffect, useRef, useState } from "react"
import { format } from "date-fns"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { formatCurrency } from "@/lib/report-summary"
import { applyTripTransactionChanges, getTravelTransactionsForTrip } from "@/lib/trips"
import { getSpendingAmount } from "@/lib/utils"

type Candidates = Awaited<ReturnType<typeof getTravelTransactionsForTrip>>

export function TripTransactionPicker({ tripId, onSaved }: { tripId: string; onSaved: () => void }) {
  const [open, setOpen] = useState(false)
  const saving = useRef(false)

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!saving.current) setOpen(next) }}>
      <DialogTrigger asChild><Button variant="outline">Associate transactions</Button></DialogTrigger>
      {open && (
        <PickerContent tripId={tripId} saving={saving} onClose={() => setOpen(false)} onSaved={onSaved} />
      )}
    </Dialog>
  )
}

function PickerContent({ tripId, saving, onClose, onSaved }: {
  tripId: string
  saving: React.RefObject<boolean>
  onClose: () => void
  onSaved: () => void
}) {
  const [attempt, setAttempt] = useState(0)
  const [rows, setRows] = useState<Candidates | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [search, setSearch] = useState("")
  const [changed, setChanged] = useState(() => new Set<string>())
  const [busy, setBusy] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  const mounted = useRef(false)

  useLayoutEffect(() => {
    mounted.current = true
    let active = true
    getTravelTransactionsForTrip(tripId).then(
      (candidates) => { if (active) setRows(candidates) },
      () => { if (active) setLoadFailed(true) },
    )
    return () => {
      active = false
      mounted.current = false
    }
  }, [tripId, attempt])

  async function save() {
    if (!rows || saving.current) return
    if (!changed.size) {
      onClose()
      return
    }

    const added: string[] = []
    const removed: string[] = []
    for (const { transaction, associated } of rows) {
      if (transaction.id && changed.has(transaction.id)) {
        if (associated) removed.push(transaction.id)
        else added.push(transaction.id)
      }
    }
    saving.current = true
    setBusy(true)
    setSaveFailed(false)
    try {
      await applyTripTransactionChanges(tripId, added, removed)
    } catch {
      if (mounted.current) setSaveFailed(true)
      return
    } finally {
      saving.current = false
      if (mounted.current) setBusy(false)
    }
    if (mounted.current) {
      toast.success("Trip transactions updated")
      onClose()
      onSaved()
    }
  }

  const term = search.trim().toLowerCase()
  const visible = rows?.filter(({ transaction }) => !term ||
    transaction.merchant.toLowerCase().includes(term) ||
    format(transaction.date, "MMM d, yyyy").toLowerCase().includes(term))
  const selected = rows?.filter(({ transaction, associated }) =>
    transaction.id && associated !== changed.has(transaction.id)).length

  return (
    <DialogContent className="max-w-[760px]" showCloseButton={!busy}>
      <DialogHeader>
        <DialogTitle>Associate Travel Transactions</DialogTitle>
        <DialogDescription>Pick transactions categorized as Travel to include in this trip.</DialogDescription>
      </DialogHeader>
      {loadFailed ? (
        <div>
          <p role="alert">Failed to load travel transactions.</p>
          <Button variant="outline" onClick={() => { setLoadFailed(false); setAttempt(attempt + 1) }}>Retry</Button>
        </div>
      ) : !rows ? (
        <p role="status">Loading travel transactions…</p>
      ) : (
        <>
          <Input placeholder="Search merchant or date…" value={search} onChange={(e) => setSearch(e.target.value)} />
          <div className="max-h-[360px] space-y-2 overflow-y-auto rounded-md border p-2">
            {visible?.length ? visible.map(({ transaction, associated }) => {
              const id = transaction.id
              if (!id) return null
              return (
                <label key={id} className="grid cursor-pointer grid-cols-[auto_8.5rem_minmax(0,1fr)_7.5rem] items-center gap-3 rounded-md border px-3 py-2 hover:bg-muted/30">
                  <input type="checkbox" className="h-4 w-4 accent-primary" disabled={busy}
                    checked={associated !== changed.has(id)}
                    onChange={() => setChanged((previous) => {
                      const next = new Set(previous)
                      if (next.has(id)) next.delete(id)
                      else next.add(id)
                      return next
                    })}
                  />
                  <span className="text-sm text-muted-foreground">{format(transaction.date, "MMM d, yyyy")}</span>
                  <span className="truncate text-sm font-medium">{transaction.merchant}</span>
                  <span className="text-right text-sm font-semibold">{formatCurrency(getSpendingAmount(transaction))}</span>
                </label>
              )
            }) : <p className="py-10 text-center text-sm text-muted-foreground">No Travel transactions found.</p>}
          </div>
        </>
      )}
      {saveFailed && <p role="alert">Failed to update trip transactions. Retry, or reopen the picker to refresh availability.</p>}
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">{rows && `${selected} selected`}</p>
        <div className="flex items-center gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button type="button" disabled={busy || !rows} onClick={save}>Save associations</Button>
        </div>
      </div>
    </DialogContent>
  )
}
