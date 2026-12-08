export interface ParsedDepositMeta {
  batchId: string | null
  totalDeposit: number | null
  cleanNotes: string
}

export interface DepositAllocationItem {
  paymentId: string
  invoiceId: string | null
  invoiceNumber: string
  amount: number
  recordedAt: string
  method: string
  reference: string | null
  notes: string | null
  recordedBy: string
  rawPayment?: any
}

export interface CustomerDepositRecord {
  id: string
  batchId: string | null
  date: string
  totalDeposit: number
  method: string
  reference: string | null
  recordedBy: string
  cleanNotes: string
  isBulkAllocation: boolean
  allocations: DepositAllocationItem[]
  /** Running client balance right before this deposit was applied */
  balanceBefore?: number
  /** Running client balance right after this deposit was deducted */
  balanceAfter?: number
}

const DEPOSIT_TAG_RE = /\s*\[DEPOSIT_BATCH:([^|\]]+)\|TOTAL:([0-9.]+)\]\s*/i

/**
 * Creates a traceable deposit batch tag embedded inside payment notes so every
 * invoice deduction stays permanently linked to the exact deposit the client paid.
 */
export function buildDepositBatchId(): string {
  const now = new Date()
  const yy = String(now.getUTCFullYear()).slice(-2)
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(now.getUTCDate()).padStart(2, '0')
  const hh = String(now.getUTCHours()).padStart(2, '0')
  const min = String(now.getUTCMinutes()).padStart(2, '0')
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase()
  return `DEP-${yy}${mm}${dd}-${hh}${min}-${rand}`
}

export function formatDepositPaymentNote(params: {
  totalDeposit: number
  batchId: string
  customerName: string
  userNotes?: string
}): string {
  const base = params.userNotes?.trim()
    ? `${params.userNotes.trim()} (Deposit)`
    : `Deposit received for ${params.customerName}`
  return `${base} [DEPOSIT_BATCH:${params.batchId}|TOTAL:${params.totalDeposit.toFixed(2)}]`
}

export function parseDepositMetadata(notes?: string | null): ParsedDepositMeta {
  if (!notes) {
    return { batchId: null, totalDeposit: null, cleanNotes: '' }
  }
  const match = notes.match(DEPOSIT_TAG_RE)
  if (!match) {
    return { batchId: null, totalDeposit: null, cleanNotes: notes.trim() }
  }
  const batchId = match[1]?.trim() || null
  const totalNum = parseFloat(match[2])
  const cleanNotes = notes.replace(DEPOSIT_TAG_RE, ' ').replace(/\s+/g, ' ').trim()
  return {
    batchId,
    totalDeposit: isNaN(totalNum) ? null : Math.round(totalNum * 100) / 100,
    cleanNotes,
  }
}

function isLegacyBulkNote(notes?: string | null): boolean {
  if (!notes) return false
  return /customer ledger clearance|bulk settlement/i.test(notes)
}

/**
 * Groups individual invoice payment allocations into logical client deposits.
 * - New bulk settlements group explicitly by DEPOSIT_BATCH tag.
 * - Legacy bulk settlements group automatically when recorded within 25s by the same cashier/method/reference.
 * - Single-invoice payments remain individual deposits so every installment stays visible.
 */
export function groupPaymentsIntoDeposits(
  payments: any[],
  invoiceNumberMap: Map<string, string>
): CustomerDepositRecord[] {
  if (!payments || payments.length === 0) return []

  // Sort ascending chronologically so grouping and numbering are deterministic
  const sorted = [...payments].sort(
    (a, b) => new Date(a.recorded_at).getTime() - new Date(b.recorded_at).getTime()
  )

  const groups: CustomerDepositRecord[] = []
  const byBatchId = new Map<string, CustomerDepositRecord>()

  for (const p of sorted) {
    const meta = parseDepositMetadata(p.notes)
    const invNum = (p.invoice_id && invoiceNumberMap.get(p.invoice_id)) || 'Account'
    const recordedBy = p.profiles?.full_name || p.recordedBy || 'Accounts Staff'
    const amount = Math.round(Number(p.amount || 0) * 100) / 100

    const alloc: DepositAllocationItem = {
      paymentId: p.id,
      invoiceId: p.invoice_id || null,
      invoiceNumber: invNum,
      amount,
      recordedAt: p.recorded_at,
      method: p.method || 'cash',
      reference: p.reference || null,
      notes: meta.cleanNotes || null,
      recordedBy,
      rawPayment: p,
    }

    // 1. Explicit deposit batch tag
    if (meta.batchId) {
      let existing = byBatchId.get(meta.batchId)
      if (!existing) {
        existing = {
          id: `dep-${meta.batchId}`,
          batchId: meta.batchId,
          date: p.recorded_at,
          totalDeposit: meta.totalDeposit ?? amount,
          method: p.method || 'cash',
          reference: p.reference || null,
          recordedBy,
          cleanNotes: meta.cleanNotes || 'Customer deposit applied to invoices',
          isBulkAllocation: true,
          allocations: [],
        }
        byBatchId.set(meta.batchId, existing)
        groups.push(existing)
      }
      existing.allocations.push(alloc)
      continue
    }

    // 2. Legacy bulk settlement heuristic (same cashier, method, ref, within 25s)
    if (isLegacyBulkNote(p.notes) && groups.length > 0) {
      const prev = groups[groups.length - 1]
      const prevLastTime = new Date(
        prev.allocations[prev.allocations.length - 1]?.recordedAt || prev.date
      ).getTime()
      const curTime = new Date(p.recorded_at).getTime()
      const sameCashier = prev.recordedBy === recordedBy
      const sameMethod = prev.method === (p.method || 'cash')
      const sameRef = (prev.reference || '') === (p.reference || '')
      const sameNote = prev.cleanNotes === (meta.cleanNotes || '')

      if (
        !prev.batchId &&
        prev.isBulkAllocation &&
        sameCashier &&
        sameMethod &&
        sameRef &&
        sameNote &&
        Math.abs(curTime - prevLastTime) <= 25_000
      ) {
        prev.allocations.push(alloc)
        prev.totalDeposit = Math.round((prev.totalDeposit + amount) * 100) / 100
        continue
      }
    }

    // 3. Start a new deposit record
    groups.push({
      id: `dep-${p.id}`,
      batchId: null,
      date: p.recorded_at,
      totalDeposit: amount,
      method: p.method || 'cash',
      reference: p.reference || null,
      recordedBy,
      cleanNotes: meta.cleanNotes || '',
      isBulkAllocation: isLegacyBulkNote(p.notes),
      allocations: [alloc],
    })
  }

  // Ensure totalDeposit matches the live sum of active allocations (in case an admin reversed one leg)
  for (const g of groups) {
    const allocSum = Math.round(g.allocations.reduce((s, a) => s + a.amount, 0) * 100) / 100
    g.totalDeposit = allocSum
    if (g.allocations.length > 1) {
      g.isBulkAllocation = true
    }
  }

  return groups
}
