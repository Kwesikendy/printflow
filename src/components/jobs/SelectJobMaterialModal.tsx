'use client'

import { useState, useEffect, useMemo } from 'react'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/Dialog'
import { Button } from '@/components/ui/Button'
import {
  Boxes,
  CheckCircle2,
  Ruler,
  AlertTriangle,
  Ban,
  Search,
  Printer,
  Check,
  X,
  Layers,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import {
  type MaterialLike,
  calculateJobConsumption,
  recommendMaterialForJob,
  parseRollDimensions,
} from '@/lib/material-matching'
import type { Job } from '@/types/database'

export interface JobMaterialSelection {
  jobId: string
  jobNumber: string
  /** First selected material ID or 'none' (kept for compatibility) */
  materialId: string | 'none'
  /** All selected materials and the area in m² deducted from each */
  materials: Array<{ materialId: string; areaM2: number }>
}

interface SelectJobMaterialModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  mode: 'start' | 'complete'
  jobs: Job[]
  materials: MaterialLike[]
  isSubmitting?: boolean
  onConfirm: (selections: JobMaterialSelection[]) => Promise<void> | void
}

type MultiUsageMode = 'full_each' | 'split'

/**
 * Print room picks one or more exact materials for each job. Nothing is pre-selected:
 * the system never guesses, so the inventory always matches what was really used.
 */
export function SelectJobMaterialModal({
  open,
  onOpenChange,
  mode,
  jobs,
  materials,
  isSubmitting = false,
  onConfirm,
}: SelectJobMaterialModalProps) {
  // jobId -> array of selected material IDs (or ['none'] for explicit no-material)
  const [selectedMap, setSelectedMap] = useState<Record<string, string[]>>({})
  const [usageModeMap, setUsageModeMap] = useState<Record<string, MultiUsageMode>>({})
  const [splitAreasMap, setSplitAreasMap] = useState<Record<string, Record<string, string>>>({})
  const [search, setSearch] = useState<Record<string, string>>({})

  // Reset every time the popup opens so a previous choice is never carried over
  useEffect(() => {
    if (open) {
      setSelectedMap({})
      setUsageModeMap({})
      setSplitAreasMap({})
      setSearch({})
    }
  }, [open, jobs])

  const enrichedMaterials = useMemo(
    () => materials.map(m => ({ ...m, parsed: parseRollDimensions(m) })),
    [materials]
  )

  const jobConsumptions = useMemo(() => {
    const map: Record<string, ReturnType<typeof calculateJobConsumption>> = {}
    for (const job of jobs) {
      const productName = (job as any)?.product_types?.name || 'Print Job'
      map[job.id] = calculateJobConsumption(
        job.width,
        job.height,
        job.quantity,
        job.dimension_unit,
        productName
      )
    }
    return map
  }, [jobs])

  const toggleMaterial = (jobId: string, materialId: string) => {
    const totalArea = jobConsumptions[jobId]?.totalAreaM2 || 0
    setSelectedMap(prev => {
      const current = (prev[jobId] || []).filter(id => id !== 'none')
      const exists = current.includes(materialId)
      const next = exists ? current.filter(id => id !== materialId) : [...current, materialId]

      // Re-balance default split areas when the set of selected materials changes
      if (next.length > 1) {
        const evenShare = (totalArea / next.length).toFixed(2)
        setSplitAreasMap(prevSplits => {
          const nextJobSplits: Record<string, string> = {}
          for (const id of next) {
            nextJobSplits[id] = evenShare
          }
          return { ...prevSplits, [jobId]: nextJobSplits }
        })
      }

      return { ...prev, [jobId]: next }
    })
  }

  const selectNone = (jobId: string) => {
    setSelectedMap(prev => ({ ...prev, [jobId]: ['none'] }))
  }

  const setJobUsageMode = (jobId: string, nextMode: MultiUsageMode) => {
    setUsageModeMap(prev => ({ ...prev, [jobId]: nextMode }))
    if (nextMode === 'split') {
      const ids = (selectedMap[jobId] || []).filter(id => id !== 'none')
      const totalArea = jobConsumptions[jobId]?.totalAreaM2 || 0
      if (ids.length > 0) {
        const evenShare = (totalArea / ids.length).toFixed(2)
        const nextJobSplits: Record<string, string> = {}
        for (const id of ids) {
          nextJobSplits[id] = evenShare
        }
        setSplitAreasMap(prev => ({ ...prev, [jobId]: nextJobSplits }))
      }
    }
  }

  const updateSplitArea = (jobId: string, materialId: string, val: string) => {
    setSplitAreasMap(prev => ({
      ...prev,
      [jobId]: {
        ...(prev[jobId] || {}),
        [materialId]: val,
      },
    }))
  }

  const getAllocationsForJob = (jobId: string): Array<{ materialId: string; areaM2: number }> => {
    const ids = (selectedMap[jobId] || []).filter(id => id !== 'none')
    if (ids.length === 0) return []
    const totalArea = jobConsumptions[jobId]?.totalAreaM2 || 0
    const usageMode = usageModeMap[jobId] || 'full_each'

    if (ids.length === 1 || usageMode === 'full_each') {
      return ids.map(id => ({ materialId: id, areaM2: totalArea }))
    }

    const jobSplits = splitAreasMap[jobId] || {}
    return ids.map(id => {
      const parsed = parseFloat(jobSplits[id] || '')
      return {
        materialId: id,
        areaM2: !isNaN(parsed) && parsed > 0 ? parsed : 0,
      }
    })
  }

  const allChosen =
    jobs.length > 0 &&
    jobs.every(j => {
      const ids = selectedMap[j.id] || []
      if (ids.length === 0) return false
      if (ids.length === 1 && ids[0] === 'none') return true
      const allocs = getAllocationsForJob(j.id)
      return allocs.length > 0 && allocs.every(a => a.areaM2 > 0)
    })

  const isStart = mode === 'start'

  const handleConfirm = async () => {
    if (!allChosen) return
    await onConfirm(
      jobs.map(j => {
        const ids = selectedMap[j.id] || []
        const isNone = ids.length === 1 && ids[0] === 'none'
        const allocs = isNone ? [] : getAllocationsForJob(j.id)
        return {
          jobId: j.id,
          jobNumber: j.job_number,
          materialId: isNone ? 'none' : allocs[0]?.materialId || 'none',
          materials: allocs,
        }
      })
    )
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-lg font-bold text-slate-900 flex items-center gap-2.5 font-heading">
            <Boxes className="w-5 h-5 text-slate-700 shrink-0" />
            <div>
              <span>
                {jobs.length > 1
                  ? `Select Materials for ${jobs.length} Jobs`
                  : 'Select Material(s) to Print On'}
              </span>
              <p className="text-xs font-normal text-slate-500 mt-0.5">
                Pick one or more materials used for each job. Stock is reduced
                {isStart ? ' as soon as you start printing.' : ' when you confirm.'}
              </p>
            </div>
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4 my-3">
          {jobs.map((job, idx) => {
            const productName = (job as any)?.product_types?.name || 'Print Job'
            const consumption = jobConsumptions[job.id]
            const rec = recommendMaterialForJob(job as any, materials)
            const suggestedIds = new Set(rec.familyCandidates.map(c => c.id))
            const q = (search[job.id] || '').trim().toLowerCase()

            const options = enrichedMaterials
              .filter(m => !q || m.name.toLowerCase().includes(q))
              .sort((a, b) => {
                const aS = suggestedIds.has(a.id) ? 0 : 1
                const bS = suggestedIds.has(b.id) ? 0 : 1
                if (aS !== bS) return aS - bS
                return a.name.localeCompare(b.name)
              })

            const selectedIds = selectedMap[job.id] || []
            const isNoneSelected = selectedIds.length === 1 && selectedIds[0] === 'none'
            const materialIds = selectedIds.filter(id => id !== 'none')
            const selectedMats = materialIds
              .map(id => enrichedMaterials.find(m => m.id === id))
              .filter((m): m is NonNullable<typeof m> => Boolean(m))
            const usageMode = usageModeMap[job.id] || 'full_each'
            const allocations = isNoneSelected ? [] : getAllocationsForJob(job.id)
            const splitSum = allocations.reduce((acc, a) => acc + a.areaM2, 0)

            return (
              <div key={job.id} className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 space-y-3">
                {/* Job header */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2.5 border-b border-slate-200/80">
                  <div className="flex items-center gap-2 flex-wrap">
                    {jobs.length > 1 && (
                      <span className="w-5 h-5 rounded-full bg-slate-200 text-slate-800 text-xs font-bold flex items-center justify-center">
                        {idx + 1}
                      </span>
                    )}
                    <span className="font-mono text-xs font-bold bg-white px-2 py-0.5 rounded border border-slate-200 text-slate-800">
                      {job.job_number}
                    </span>
                    <span className="font-bold text-sm text-slate-900">{productName}</span>
                  </div>
                  <div className="flex items-center gap-2 text-xs font-mono tabular-nums">
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700 font-semibold">
                      <Ruler className="w-3 h-3 text-slate-500" />
                      {consumption.widthFt}ft × {consumption.heightFt}ft
                    </span>
                    <span className="px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-800 font-bold">
                      Qty {consumption.quantity} • {consumption.totalAreaM2.toFixed(2)} m²
                    </span>
                  </div>
                </div>

                {/* Selected material chips */}
                {selectedMats.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] font-semibold text-slate-500 mr-1">
                      Selected ({selectedMats.length}):
                    </span>
                    {selectedMats.map(m => (
                      <span
                        key={m.id}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 text-white text-[11px] font-semibold"
                      >
                        <span className="truncate max-w-[180px]">{m.name}</span>
                        <button
                          type="button"
                          onClick={() => toggleMaterial(job.id, m.id)}
                          className="ml-0.5 text-slate-300 hover:text-white"
                          aria-label={`Remove ${m.name}`}
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}

                {/* Search */}
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={search[job.id] || ''}
                    onChange={e => setSearch(prev => ({ ...prev, [job.id]: e.target.value }))}
                    placeholder="Search materials by name (click one or more)..."
                    className="w-full pl-8 pr-3 py-2 bg-white border border-slate-300 rounded-xl text-xs text-slate-900 focus:ring-2 focus:ring-sky-500/20"
                  />
                </div>

                {/* Material list (multi-select) */}
                <div className="max-h-56 overflow-y-auto space-y-1.5 pr-1">
                  {options.length === 0 && (
                    <p className="text-xs text-slate-500 py-3 text-center">No materials match your search.</p>
                  )}
                  {options.map(m => {
                    const isSelected = materialIds.includes(m.id)
                    const stock = Number(m.qty_rolls) || 0
                    const isSuggested = suggestedIds.has(m.id)
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => toggleMaterial(job.id, m.id)}
                        className={cn(
                          'w-full text-left p-2.5 rounded-xl border transition-all flex items-center justify-between gap-2',
                          isSelected
                            ? 'bg-slate-900 text-white border-slate-900 shadow-xs'
                            : stock > 0
                            ? 'bg-white text-slate-800 border-slate-200 hover:border-slate-400'
                            : 'bg-slate-100/70 text-slate-500 border-slate-200 hover:border-slate-300'
                        )}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span
                            className={cn(
                              'w-4 h-4 rounded flex items-center justify-center border shrink-0 transition-colors',
                              isSelected
                                ? 'bg-emerald-500 border-emerald-500 text-white'
                                : 'bg-white border-slate-300'
                            )}
                          >
                            {isSelected && <Check className="w-3 h-3 stroke-[3]" />}
                          </span>
                          <div className="min-w-0">
                            <div className="font-bold text-xs truncate">{m.name}</div>
                            <div
                              className={cn(
                                'text-[11px] font-mono tabular-nums mt-0.5',
                                isSelected ? 'text-slate-300' : 'text-slate-500'
                              )}
                            >
                              {m.parsed.widthSummary} • {stock.toFixed(2)} rolls (
                              {(stock * m.parsed.effectiveAreaPerRollM2).toFixed(0)} m²)
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {isSuggested && (
                            <span
                              className={cn(
                                'px-1.5 py-0.5 rounded text-[10px] font-bold',
                                isSelected
                                  ? 'bg-white/20 text-white'
                                  : 'bg-sky-50 text-sky-700 border border-sky-200'
                              )}
                            >
                              Similar
                            </span>
                          )}
                          {stock <= 0 && (
                            <span
                              className={cn(
                                'px-1.5 py-0.5 rounded text-[10px] font-bold',
                                isSelected
                                  ? 'bg-amber-400/30 text-white'
                                  : 'bg-rose-50 text-rose-700 border border-rose-200'
                              )}
                            >
                              Out of stock
                            </span>
                          )}
                        </div>
                      </button>
                    )
                  })}
                </div>

                {/* Explicit no-material choice */}
                <button
                  type="button"
                  onClick={() => selectNone(job.id)}
                  className={cn(
                    'w-full text-left px-3 py-2 rounded-xl border text-xs font-semibold flex items-center gap-2 transition-all',
                    isNoneSelected
                      ? 'bg-slate-800 text-white border-slate-800'
                      : 'bg-white text-slate-600 border-dashed border-slate-300 hover:border-slate-400'
                  )}
                >
                  <Ban className="w-3.5 h-3.5 shrink-0" />
                  This job uses no stocked material (paper / outsourced / design only)
                </button>

                {/* Multi-material deduction mode selector (only shown when 2+ materials picked) */}
                {selectedMats.length > 1 && (
                  <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                        <Layers className="w-3.5 h-3.5 text-slate-600" />
                        How are these {selectedMats.length} materials used?
                      </span>
                    </div>
                    <div className="p-1 bg-slate-100 rounded-lg grid grid-cols-2 gap-1">
                      <button
                        type="button"
                        onClick={() => setJobUsageMode(job.id, 'full_each')}
                        className={cn(
                          'py-1.5 px-2 text-xs font-bold rounded-md transition-all',
                          usageMode === 'full_each'
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        )}
                      >
                        Full job size each
                      </button>
                      <button
                        type="button"
                        onClick={() => setJobUsageMode(job.id, 'split')}
                        className={cn(
                          'py-1.5 px-2 text-xs font-bold rounded-md transition-all',
                          usageMode === 'split'
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        )}
                      >
                        Split area across rolls
                      </button>
                    </div>
                    <p className="text-[11px] text-slate-500">
                      {usageMode === 'full_each'
                        ? `Deducts the full ${consumption.totalAreaM2.toFixed(2)} m² from each selected material (e.g. SAV + Laminate or Board).`
                        : `Split the ${consumption.totalAreaM2.toFixed(2)} m² job across rolls (e.g. finished one roll and continued on another).`}
                    </p>

                    {usageMode === 'split' && (
                      <div className="space-y-2 pt-1">
                        {selectedMats.map(m => (
                          <div
                            key={m.id}
                            className="flex items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5"
                          >
                            <span className="text-xs font-semibold text-slate-800 truncate">{m.name}</span>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <input
                                type="number"
                                step="0.01"
                                min="0.01"
                                value={splitAreasMap[job.id]?.[m.id] ?? ''}
                                onChange={e => updateSplitArea(job.id, m.id, e.target.value)}
                                className="w-20 text-right px-2 py-1 bg-white border border-slate-300 rounded-md text-xs font-mono font-bold text-slate-900"
                              />
                              <span className="text-[11px] font-mono text-slate-500">m²</span>
                            </div>
                          </div>
                        ))}
                        <div className="flex items-center justify-between text-[11px] font-mono px-1">
                          <span className="text-slate-500">Total split area:</span>
                          <span
                            className={cn(
                              'font-bold',
                              Math.abs(splitSum - consumption.totalAreaM2) > 0.05
                                ? 'text-amber-700'
                                : 'text-emerald-700'
                            )}
                          >
                            {splitSum.toFixed(2)} / {consumption.totalAreaM2.toFixed(2)} m²
                          </span>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Live summary */}
                {selectedIds.length === 0 && (
                  <div className="rounded-lg bg-amber-50 border border-amber-200 p-2.5 flex items-center gap-2 text-xs text-amber-800">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>Pick at least one material for this job to continue.</span>
                  </div>
                )}

                {selectedMats.length > 0 && (
                  <div className="space-y-1.5">
                    {selectedMats.map(selectedMat => {
                      const alloc = allocations.find(a => a.materialId === selectedMat.id)
                      const targetArea = alloc?.areaM2 || 0
                      const rollArea = selectedMat.parsed.effectiveAreaPerRollM2 || 0
                      const rollsNeeded = rollArea > 0 ? targetArea / rollArea : 0
                      const currentRolls = Number(selectedMat.qty_rolls) || 0
                      const notEnough = rollsNeeded > currentRolls + 0.0001
                      const tooNarrow =
                        selectedMat.parsed.effectiveWidthM + 0.035 < consumption.shortSideM

                      return (
                        <div
                          key={selectedMat.id}
                          className={cn(
                            'rounded-lg border p-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs',
                            notEnough ? 'bg-rose-50 border-rose-200' : 'bg-white border-slate-200/90'
                          )}
                        >
                          <div className="flex items-center gap-2">
                            {notEnough || tooNarrow ? (
                              <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />
                            ) : (
                              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                            )}
                            <div>
                              <span className="font-bold text-slate-800">
                                Deducting {targetArea.toFixed(2)} m² ({rollsNeeded.toFixed(3)} rolls)
                              </span>
                              <span className="text-slate-500 ml-1">
                                from <strong>{selectedMat.name}</strong>
                              </span>
                              {tooNarrow && (
                                <p className="text-amber-700 mt-0.5">
                                  This roll is narrower than the job&apos;s short side.
                                </p>
                              )}
                              {notEnough && (
                                <p className="text-rose-700 mt-0.5">
                                  System stock is lower than needed - stock will be set to 0 and flagged for a recount.
                                </p>
                              )}
                            </div>
                          </div>
                          <div className="font-mono tabular-nums text-[11px] font-semibold text-slate-600 shrink-0">
                            Stock after:{' '}
                            <strong className="text-slate-900">
                              {Math.max(0, currentRolls - rollsNeeded).toFixed(2)} rolls
                            </strong>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}

                {isNoneSelected && (
                  <div className="rounded-lg bg-slate-100 border border-slate-200 p-2.5 flex items-center gap-2 text-xs text-slate-600">
                    <Ban className="w-4 h-4 text-slate-400 shrink-0" />
                    <span>No stock will be deducted for this job.</span>
                  </div>
                )}
              </div>
            )
          })}
        </div>

        <DialogFooter className="flex flex-col sm:flex-row sm:items-center justify-end gap-2 border-t border-slate-200 pt-3">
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
            type="button"
            variant={isStart ? 'primary' : 'success'}
            loading={isSubmitting}
            disabled={!allChosen}
            onClick={handleConfirm}
            className="text-xs font-bold px-4"
          >
            {isStart ? <Printer className="w-4 h-4 mr-1.5" /> : <CheckCircle2 className="w-4 h-4 mr-1.5" />}
            {isStart
              ? jobs.length > 1
                ? `Confirm & Start Printing (${jobs.length})`
                : 'Confirm & Start Printing'
              : jobs.length > 1
              ? `Confirm & Complete (${jobs.length})`
              : 'Confirm & Mark Completed'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
