'use client'

import { useState } from 'react'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/Dialog'
import { Button } from '@/components/ui/Button'
import { Label } from '@/components/ui/Label'
import { batchRestockAction, prepareInventoryForRestockAction } from '@/app/actions/inventory'
import { toast } from 'sonner'
import { PackagePlus, RefreshCw, AlertCircle, Search } from 'lucide-react'
import { formatCurrency, cn } from '@/lib/utils'

interface MaterialItem {
  id: string
  name: string
  unit: string
  qty_rolls: number
  unit_cost: number
  roll_width?: number
  roll_length?: number
  roll_height?: number
}

interface BatchRestockModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  materials: MaterialItem[]
  onSuccess: () => void
}

interface BatchEntry {
  rolls: string
  width: string
  height: string
  cost: string
}

export function BatchRestockModal({
  open,
  onOpenChange,
  materials,
  onSuccess,
}: BatchRestockModalProps) {
  const [deliveryRef, setDeliveryRef] = useState('')
  const [filterQuery, setFilterQuery] = useState('')
  const [entryMode, setEntryMode] = useState<'count' | 'dimensions'>('count')
  const [dimUnit, setDimUnit] = useState<'m' | 'ft'>('m')
  const [entries, setEntries] = useState<Record<string, BatchEntry>>({})
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [isResetting, setIsResetting] = useState(false)
  const [showResetConfirm, setShowResetConfirm] = useState(false)

  const getEntry = (m: MaterialItem): BatchEntry => {
    return entries[m.id] || { rolls: '', width: '', height: '', cost: String(m.unit_cost || '') }
  }

  const updateEntry = (
    id: string,
    field: keyof BatchEntry,
    value: string,
    defaultCost: number
  ) => {
    setEntries((prev) => {
      const current = prev[id] || { rolls: '', width: '', height: '', cost: String(defaultCost || '') }
      return {
        ...prev,
        [id]: {
          ...current,
          [field]: value,
        },
      }
    })
  }

  const getComputedRolls = (m: MaterialItem, entry: BatchEntry): { rolls: number; areaM2: number } => {
    const unitArea = (Number(m.roll_width) || 0) * (Number(m.roll_height || m.roll_length) || 0)
    if (entryMode === 'dimensions') {
      const w = parseFloat(entry.width)
      const h = parseFloat(entry.height)
      if (isNaN(w) || w <= 0 || isNaN(h) || h <= 0) return { rolls: 0, areaM2: 0 }
      const factor = dimUnit === 'ft' ? 0.3048 : 1
      const areaM2 = (w * factor) * (h * factor)
      const rolls = unitArea > 0 ? areaM2 / unitArea : 1
      return { rolls, areaM2 }
    }
    const rolls = parseFloat(entry.rolls)
    if (isNaN(rolls) || rolls <= 0) return { rolls: 0, areaM2: 0 }
    return { rolls, areaM2: rolls * unitArea }
  }

  const activeItems = materials
    .map((m) => {
      const entry = getEntry(m)
      const computed = getComputedRolls(m, entry)
      return { material: m, entry, ...computed }
    })
    .filter((item) => item.rolls > 0)

  const totalRolls = activeItems.reduce((acc, item) => acc + item.rolls, 0)
  const totalValuation = activeItems.reduce((acc, item) => {
    const cost = parseFloat(item.entry.cost) || 0
    return acc + item.rolls * cost
  }, 0)

  const handleBatchSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (activeItems.length === 0) {
      toast.error(
        entryMode === 'dimensions'
          ? 'Please enter width and height for at least one material.'
          : 'Please enter quantities for at least one material.'
      )
      return
    }

    setIsSubmitting(true)
    try {
      const payload = activeItems.map((item) => ({
        materialId: item.material.id,
        rollsToAdd: item.rolls,
        costPerRoll: parseFloat(item.entry.cost) || undefined,
        dimensions:
          entryMode === 'dimensions'
            ? {
                width: parseFloat(item.entry.width),
                height: parseFloat(item.entry.height),
                unit: dimUnit,
              }
            : undefined,
      }))

      const res = await batchRestockAction(payload, deliveryRef)
      if (res.error) {
        toast.error(res.error)
      } else {
        const rollsLabel = Number.isInteger(totalRolls) ? String(totalRolls) : totalRolls.toFixed(2)
        toast.success(`Successfully restocked ${res.updatedCount} materials (+${rollsLabel} total units)!`)
        setEntries({})
        setDeliveryRef('')
        onOpenChange(false)
        onSuccess()
      }
    } catch (err: any) {
      toast.error(err.message || 'Failed to submit batch restock')
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleZeroOutAll = async () => {
    setIsResetting(true)
    try {
      const res = await prepareInventoryForRestockAction('Manual reset ahead of incoming shipment intake')
      if (res.error) {
        toast.error(res.error)
      } else {
        toast.success(`Inventory prepared: ${res.resetCount} materials zeroed out for fresh shipment!`)
        setShowResetConfirm(false)
        onSuccess()
      }
    } catch (err: any) {
      toast.error(err.message || 'Failed to prepare inventory')
    } finally {
      setIsResetting(false)
    }
  }

  const filteredMaterials = materials.filter((m) =>
    m.name.toLowerCase().includes(filterQuery.toLowerCase())
  )

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl max-h-[90vh] flex flex-col p-0 overflow-hidden bg-white">
        <DialogHeader className="p-6 pb-4 border-b border-slate-100 shrink-0">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <DialogTitle className="text-xl font-bold text-slate-900 flex items-center gap-2">
                <PackagePlus className="w-5 h-5 text-sky-600" />
                Shipment Restock Intake
              </DialogTitle>
              <p className="text-xs text-slate-500 mt-1">
                Enter stock received by roll/sheet count or by exact width and height. All updates are logged with audit timestamps.
              </p>
            </div>

            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setShowResetConfirm(true)}
              className="text-xs font-semibold border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 self-start sm:self-center"
            >
              <RefreshCw className="w-3.5 h-3.5 mr-1 text-amber-600" />
              Reset All Stock to 0
            </Button>
          </div>
        </DialogHeader>

        {showResetConfirm && (
          <div className="mx-6 mt-4 p-4 rounded-xl border border-amber-200 bg-amber-50/80 text-xs text-amber-900 space-y-2">
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold">Zero out all stock balances before restocking?</p>
                <p className="text-amber-800 mt-0.5">
                  This will set all materials to 0 rolls so your incoming shipment counts are recorded cleanly with zero historical discrepancies. An audit log entry will be saved.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 pt-1 justify-end">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setShowResetConfirm(false)}
                disabled={isResetting}
                className="text-xs h-7"
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={handleZeroOutAll}
                loading={isResetting}
                className="text-xs h-7 bg-amber-600 hover:bg-amber-700 text-white font-bold"
              >
                Confirm Zero-Out All
              </Button>
            </div>
          </div>
        )}

        <form onSubmit={handleBatchSubmit} className="flex-1 flex flex-col min-h-0">
          {/* Delivery Note, Filter & Mode Header */}
          <div className="p-6 py-4 bg-slate-50/70 border-b border-slate-100 space-y-3 shrink-0">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <Label className="text-xs font-bold text-slate-700 mb-1 block">
                  Delivery Note / Invoice Reference
                </Label>
                <input
                  type="text"
                  value={deliveryRef}
                  onChange={(e) => setDeliveryRef(e.target.value)}
                  placeholder="e.g. Waybill #1048 - Supplier Delivery"
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                />
              </div>

              <div>
                <Label className="text-xs font-bold text-slate-700 mb-1 block">
                  Search Material Catalog
                </Label>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
                  <input
                    type="text"
                    value={filterQuery}
                    onChange={(e) => setFilterQuery(e.target.value)}
                    placeholder="Filter by name (e.g. 4FT, FLEXI, SAV)..."
                    className="w-full pl-8 pr-3 py-2 bg-white border border-slate-200 rounded-xl text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                  />
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="inline-flex p-1 bg-slate-200/70 rounded-xl gap-1">
                <button
                  type="button"
                  onClick={() => setEntryMode('count')}
                  className={cn(
                    'px-3 py-1.5 text-xs font-bold rounded-lg transition-all',
                    entryMode === 'count' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  )}
                >
                  Add by Count (Rolls / Sheets)
                </button>
                <button
                  type="button"
                  onClick={() => setEntryMode('dimensions')}
                  className={cn(
                    'px-3 py-1.5 text-xs font-bold rounded-lg transition-all',
                    entryMode === 'dimensions' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  )}
                >
                  Add by Width &amp; Height
                </button>
              </div>

              {entryMode === 'dimensions' && (
                <div className="inline-flex items-center gap-1.5 text-xs">
                  <span className="text-slate-500 font-semibold">Unit:</span>
                  <div className="inline-flex p-0.5 bg-white border border-slate-200 rounded-lg text-[11px] font-bold">
                    <button
                      type="button"
                      onClick={() => setDimUnit('m')}
                      className={cn(
                        'px-2.5 py-1 rounded-md transition-all',
                        dimUnit === 'm' ? 'bg-slate-900 text-white' : 'text-slate-600'
                      )}
                    >
                      Meters (m)
                    </button>
                    <button
                      type="button"
                      onClick={() => setDimUnit('ft')}
                      className={cn(
                        'px-2.5 py-1 rounded-md transition-all',
                        dimUnit === 'ft' ? 'bg-slate-900 text-white' : 'text-slate-600'
                      )}
                    >
                      Feet (ft)
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Scrollable Materials Table */}
          <div className="flex-1 overflow-y-auto p-6 pt-2 divide-y divide-slate-100">
            <div className="grid grid-cols-12 gap-2 pb-2 text-[11px] font-bold uppercase tracking-wider text-slate-400">
              <div className={entryMode === 'dimensions' ? 'col-span-4' : 'col-span-5'}>Material</div>
              <div className="col-span-2 text-right">In Stock</div>
              {entryMode === 'dimensions' ? (
                <div className="col-span-4 text-center">Width × Height ({dimUnit})</div>
              ) : (
                <div className="col-span-2 text-center">New Quantity (+)</div>
              )}
              <div className={entryMode === 'dimensions' ? 'col-span-2 text-right' : 'col-span-3 text-right'}>
                Unit Cost (GHS)
              </div>
            </div>

            {filteredMaterials.map((m) => {
              const entry = getEntry(m)
              const computed = getComputedRolls(m, entry)
              const hasQty = computed.rolls > 0
              const unitSingular = m.unit === 'sheet' ? 'sheet' : m.unit === 'piece' ? 'pc' : 'roll'

              return (
                <div
                  key={m.id}
                  className={`grid grid-cols-12 gap-2 py-2.5 items-center transition-colors rounded-lg px-1 ${
                    hasQty ? 'bg-sky-50/40 font-semibold' : ''
                  }`}
                >
                  <div className={cn(entryMode === 'dimensions' ? 'col-span-4' : 'col-span-5', 'min-w-0')}>
                    <p className="text-xs font-bold text-slate-900 truncate">{m.name}</p>
                    <p className="text-[11px] text-slate-400">
                      {m.roll_width}m × {m.roll_height || m.roll_length || 50}m ({m.unit})
                    </p>
                  </div>

                  <div className="col-span-2 text-right">
                    <span className="font-mono text-xs tabular-nums text-slate-600">
                      {m.qty_rolls.toFixed(m.qty_rolls % 1 === 0 ? 0 : 2)} {unitSingular}
                    </span>
                  </div>

                  {entryMode === 'dimensions' ? (
                    <div className="col-span-4">
                      <div className="flex items-center justify-center gap-1.5">
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={entry.width}
                          onChange={(e) => updateEntry(m.id, 'width', e.target.value, m.unit_cost)}
                          placeholder={`W (${dimUnit})`}
                          className="w-20 text-center px-2 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-mono font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                        />
                        <span className="text-xs text-slate-400 font-bold">×</span>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={entry.height}
                          onChange={(e) => updateEntry(m.id, 'height', e.target.value, m.unit_cost)}
                          placeholder={`H (${dimUnit})`}
                          className="w-20 text-center px-2 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-mono font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                        />
                      </div>
                      {hasQty && (
                        <p className="text-[10px] font-mono text-sky-700 text-center mt-0.5">
                          +{computed.rolls.toFixed(3)} {unitSingular} ({computed.areaM2.toFixed(1)} m²)
                        </p>
                      )}
                    </div>
                  ) : (
                    <div className="col-span-2">
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={entry.rolls}
                        onChange={(e) => updateEntry(m.id, 'rolls', e.target.value, m.unit_cost)}
                        placeholder="0"
                        className="w-full text-center px-2 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-mono font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                      />
                    </div>
                  )}

                  <div className={cn(entryMode === 'dimensions' ? 'col-span-2' : 'col-span-3', 'text-right')}>
                    <div className="flex items-center justify-end gap-1">
                      <span className="text-xs text-slate-400">₵</span>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={entry.cost}
                        onChange={(e) => updateEntry(m.id, 'cost', e.target.value, m.unit_cost)}
                        placeholder={String(m.unit_cost)}
                        className={cn(
                          entryMode === 'dimensions' ? 'w-20' : 'w-24',
                          'text-right px-2 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500/20'
                        )}
                      />
                    </div>
                  </div>
                </div>
              )
            })}
          </div>

          {/* Footer Summary & Submit */}
          <DialogFooter className="p-6 py-4 bg-slate-50 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shrink-0">
            <div className="text-xs text-slate-600">
              <span className="font-bold text-slate-900">{activeItems.length}</span> materials selected ·{' '}
              <span className="font-bold text-slate-900">
                {Number.isInteger(totalRolls) ? totalRolls : totalRolls.toFixed(2)}
              </span>{' '}
              total units · Est. Value:{' '}
              <span className="font-bold text-sky-700">{formatCurrency(totalValuation)}</span>
            </div>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
                disabled={isSubmitting}
                className="text-xs"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={isSubmitting || activeItems.length === 0}
                className="bg-sky-600 hover:bg-sky-700 text-white font-bold text-xs px-5 shadow-xs"
              >
                {isSubmitting ? 'Posting Restock...' : `Post Restock (${activeItems.length} Items)`}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
