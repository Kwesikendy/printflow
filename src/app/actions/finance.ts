'use server'

import { createClient, createServiceClient } from '@/lib/supabase/server'
import { revalidatePath } from 'next/cache'
import { type PaymentMethod } from '@/types/database'
import { releaseJobGroupAction } from './jobs'
import { invalidateCustomersDirectoryCache } from './customers'
import {
  buildDepositBatchId,
  formatDepositPaymentNote,
  groupPaymentsIntoDeposits,
  parseDepositMetadata,
  type CustomerDepositRecord,
} from '@/lib/payment-deposits'
import { parseAccountHierarchy } from '@/lib/customer-groups'

export interface CustomerTransactionSummary {
  name: string
  phone: string | null
  source: string
  totalJobs: number
  totalInvoiced: number
  totalPaid: number
  balance: number
  lastTransactionDate: string | null
}

export interface SubAccountBreakdown {
  name: string
  branchLabel: string | null
  phone: string | null
  jobsCount: number
  invoicesCount: number
  unpaidInvoicesCount: number
  totalBilled: number
  totalPaid: number
  balance: number
  lastTransactionDate: string | null
}

export interface StatementLedgerItem {
  id: string
  date: string
  type: 'invoice' | 'payment'
  reference: string
  description: string
  debit: number
  credit: number
  balanceBefore?: number
  runningBalance: number
  paymentMethod?: string
  recordedBy?: string
  status?: string
  /** When a payment is a client deposit (especially across multiple invoices), lists the exact deductions made from it */
  isDeposit?: boolean
  depositBatchId?: string | null
  allocations?: Array<{
    paymentId: string
    invoiceId: string | null
    invoiceNumber: string
    amount: number
  }>
}

export interface CustomerStatementData {
  customerName: string
  customerPhone: string | null
  source: string
  isConsolidated?: boolean
  subAccountsCount?: number
  subAccountNames?: string[]
  subAccounts?: SubAccountBreakdown[]
  deposits?: CustomerDepositRecord[]
  summary: {
    totalBilled: number
    totalPaid: number
    balance: number
    jobsCount: number
    invoicesCount: number
    paymentsCount: number
    depositsCount?: number
    flaggedInvoicesCount?: number
    flaggedInvoicesTotal?: number
    overpaidInvoicesCount?: number
    overpaymentCredit?: number
    firstTransactionDate: string | null
    lastTransactionDate: string | null
  }
  ledger: StatementLedgerItem[]
  invoices: any[]
  flaggedInvoices?: any[]
  payments: any[]
  jobs: any[]
}

/**
 * Splits array into chunks to prevent PostgREST URL header overflow on large queries
 */
function chunkArray<T>(arr: T[], size = 40): T[][] {
  const chunks: T[][] = []
  for (let i = 0; i < arr.length; i += size) {
    chunks.push(arr.slice(i, i + size))
  }
  return chunks
}

/**
 * Helper to get authenticated user and tenant profile
 */
async function getAuthContext() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error('Unauthorized')

  const { data: profile } = await supabase
    .from('profiles')
    .select('tenant_id, role')
    .eq('id', user.id)
    .single()

  if (!profile) throw new Error('Profile not found')
  return { user, tenantId: (profile as any).tenant_id, role: (profile as any).role }
}

/**
 * Searches for customers who have recorded transactions (jobs, invoices, payments).
 */
export async function searchTransactionCustomers(query: string): Promise<CustomerTransactionSummary[]> {
  const { tenantId } = await getAuthContext()
  const serviceSupabase = createServiceClient()
  const q = query?.trim() || ''

  // Fetch jobs for this tenant matching query (or recent if query is empty)
  let jobsQuery = serviceSupabase
    .from('jobs')
    .select('id, group_id, customer_name, customer_phone, source, line_total, status, created_at')
    .eq('tenant_id', tenantId)

  if (q.length > 0) {
    jobsQuery = jobsQuery.or(`customer_name.ilike.%${q}%,customer_phone.ilike.%${q}%`)
  }

  const { data: jobs, error: jobsErr } = await jobsQuery
    .order('created_at', { ascending: false })
    .limit(q.length > 0 ? 50 : 25)

  if (jobsErr) {
    console.error('Error searching jobs for customers:', jobsErr)
    return []
  }

  // Also query job_groups to ensure group orders are captured
  let groupsQuery = serviceSupabase
    .from('job_groups')
    .select('id, customer_name, customer_phone, source, created_at')
    .eq('tenant_id', tenantId)

  if (q.length > 0) {
    groupsQuery = groupsQuery.or(`customer_name.ilike.%${q}%,customer_phone.ilike.%${q}%`)
  }

  const { data: groups } = await groupsQuery
    .order('created_at', { ascending: false })
    .limit(q.length > 0 ? 30 : 15)

  const jobsList = (jobs as any[]) || []
  const groupsList = (groups as any[]) || []

  // Map of unique customer names
  const customerMap = new Map<string, {
    name: string
    phone: string | null
    source: string
    jobIds: string[]
    groupIds: string[]
    lastDate: string | null
  }>()

  const registerCustomer = (rawName: string, phone: string | null, source: string, jobId?: string, groupId?: string, date?: string) => {
    if (!rawName) return
    const trimmed = rawName.trim()
    const key = trimmed.toLowerCase()

    if (!customerMap.has(key)) {
      customerMap.set(key, {
        name: trimmed,
        phone: phone || null,
        source: source || 'walk_in',
        jobIds: [],
        groupIds: [],
        lastDate: date || null
      })
    }

    const entry = customerMap.get(key)!
    if (jobId && !entry.jobIds.includes(jobId)) entry.jobIds.push(jobId)
    if (groupId && !entry.groupIds.includes(groupId)) entry.groupIds.push(groupId)
    if (!entry.phone && phone) entry.phone = phone
    if (date && (!entry.lastDate || new Date(date) > new Date(entry.lastDate))) {
      entry.lastDate = date
    }
  }

  jobsList.forEach((j: any) => {
    registerCustomer(j.customer_name, j.customer_phone, j.source, j.id, j.group_id || undefined, j.created_at)
  });

  groupsList.forEach((g: any) => {
    registerCustomer(g.customer_name, g.customer_phone, g.source, undefined, g.id, g.created_at)
  })

  const customersList = Array.from(customerMap.values())
  if (customersList.length === 0) return []

  // Collect all relevant job and group IDs
  const allJobIds = Array.from(new Set(customersList.flatMap(c => c.jobIds)))
  const allGroupIds = Array.from(new Set(customersList.flatMap(c => c.groupIds)))

  // Fetch invoices for these jobs/groups in safe chunks
  let invoices: any[] = []
  const seenInvIds = new Set<string>()

  if (allJobIds.length > 0 || allGroupIds.length > 0) {
    for (const c of chunkArray(allJobIds, 40)) {
      const { data: invData } = await serviceSupabase
        .from('invoices')
        .select('id, job_id, group_id, total, status, is_flagged')
        .eq('tenant_id', tenantId)
        .in('job_id', c)

      ;(invData || []).forEach((inv: any) => {
        if (!seenInvIds.has(inv.id)) {
          seenInvIds.add(inv.id)
          invoices.push(inv)
        }
      })
    }

    for (const c of chunkArray(allGroupIds, 40)) {
      const { data: invData } = await serviceSupabase
        .from('invoices')
        .select('id, job_id, group_id, total, status, is_flagged')
        .eq('tenant_id', tenantId)
        .in('group_id', c)

      ;(invData || []).forEach((inv: any) => {
        if (!seenInvIds.has(inv.id)) {
          seenInvIds.add(inv.id)
          invoices.push(inv)
        }
      })
    }
  }

  // Filter out flagged invoices so payments and totals never include flagged invoices
  const validInvoices = invoices.filter((inv: any) => !inv.is_flagged)
  const invoiceIds = validInvoices.map(i => i.id)

  // Fetch payments for these valid invoices in safe chunks
  let payments: any[] = []
  if (invoiceIds.length > 0) {
    for (const c of chunkArray(invoiceIds, 40)) {
      const { data: payData } = await serviceSupabase
        .from('payments')
        .select('id, invoice_id, amount')
        .eq('tenant_id', tenantId)
        .in('invoice_id', c)

      payments.push(...(payData || []))
    }
  }

  // Payment totals per invoice
  const paidPerInvoice = new Map<string, number>()
  payments.forEach(p => {
    paidPerInvoice.set(p.invoice_id, (paidPerInvoice.get(p.invoice_id) || 0) + Number(p.amount))
  })

  // Build summary for each customer using ONLY valid (non-flagged) invoices
  const results: CustomerTransactionSummary[] = customersList.map(c => {
    const customerInvoices = validInvoices.filter(inv => 
      (inv.job_id && c.jobIds.includes(inv.job_id)) ||
      (inv.group_id && c.groupIds.includes(inv.group_id))
    )

    const totalInvoiced = customerInvoices.reduce((sum, inv) => sum + Number(inv.total), 0)
    const totalPaid = customerInvoices.reduce((sum, inv) => sum + (paidPerInvoice.get(inv.id) || 0), 0)
    // Sum actual unpaid balance per invoice so an overpayment on one invoice never hides unpaid debt on another
    const balance = Math.round(
      customerInvoices.reduce((sum, inv) => {
        const paid = paidPerInvoice.get(inv.id) || 0
        return sum + Math.max(0, Number(inv.total) - paid)
      }, 0) * 100
    ) / 100

    return {
      name: c.name,
      phone: c.phone,
      source: c.source,
      totalJobs: c.jobIds.length,
      totalInvoiced: Math.round(totalInvoiced * 100) / 100,
      totalPaid: Math.round(totalPaid * 100) / 100,
      balance,
      lastTransactionDate: c.lastDate
    }
  })

  // Sort by most recent transaction date descending
  return results.sort((a, b) => {
    if (!a.lastTransactionDate) return 1
    if (!b.lastTransactionDate) return -1
    return new Date(b.lastTransactionDate).getTime() - new Date(a.lastTransactionDate).getTime()
  }).slice(0, 15)
}

/**
 * Returns top recent customers with transaction history for fast 1-click selection chips.
 */
export async function getRecentTransactionCustomers(): Promise<CustomerTransactionSummary[]> {
  return searchTransactionCustomers('')
}

/**
 * Fetches the comprehensive financial statement for a customer.
 */
export async function getCustomerFinancialStatement(
  customerName: string,
  options?: {
    customerPhone?: string | null
    fromDate?: string
    toDate?: string
    consolidated?: boolean
  }
): Promise<CustomerStatementData | null> {
  const { tenantId } = await getAuthContext()
  const serviceSupabase = createServiceClient()
  const trimmedName = customerName?.trim()

  if (!trimmedName) return null

  const isConsolidated = Boolean(options?.consolidated)

  // 1. Fetch ALL matching jobs and job_groups for this account family (no 200-row cap)
  const [jobsRes, groupsRes] = await Promise.all([
    serviceSupabase
      .from('jobs')
      .select(`
        *,
        product_types ( name ),
        profiles ( full_name )
      `)
      .eq('tenant_id', tenantId)
      .ilike('customer_name', `%${trimmedName}%`)
      .order('created_at', { ascending: false })
      .limit(5000),
    serviceSupabase
      .from('job_groups')
      .select('*')
      .eq('tenant_id', tenantId)
      .ilike('customer_name', `%${trimmedName}%`)
      .limit(5000)
  ])

  if (jobsRes.error) {
    console.error('Error fetching jobs for customer statement:', jobsRes.error)
    return null
  }

  const allFamilyJobs = (jobsRes.data as any[]) || []
  const allFamilyGroups = (groupsRes.data as any[]) || []

  // Detect distinct sub-accounts (e.g. COLLAGE(AFIA), COLLAGE(KPLC), etc.)
  const distinctSubNames = new Set<string>()
  allFamilyJobs.forEach((j: any) => {
    const n = (j.customer_name || '').trim()
    if (n && n.toLowerCase() !== trimmedName.toLowerCase()) {
      distinctSubNames.add(n)
    }
  })
  allFamilyGroups.forEach((g: any) => {
    const n = (g.customer_name || '').trim()
    if (n && n.toLowerCase() !== trimmedName.toLowerCase()) {
      distinctSubNames.add(n)
    }
  })

  // Fetch invoices & payments for the entire matching family so we can compute exact sub-account balances too
  const familyJobIds = allFamilyJobs.map((j: any) => j.id)
  const familyGroupIds = Array.from(new Set([
    ...allFamilyJobs.map((j: any) => j.group_id).filter(Boolean),
    ...allFamilyGroups.map((g: any) => g.id)
  ]))

  let familyInvoices: any[] = []
  const seenFamilyInvIds = new Set<string>()

  if (familyJobIds.length > 0 || familyGroupIds.length > 0) {
    const [jobInvsChunks, grpInvsChunks] = await Promise.all([
      Promise.all(chunkArray(familyJobIds, 50).map(c =>
        serviceSupabase
          .from('invoices')
          .select('*')
          .eq('tenant_id', tenantId)
          .in('job_id', c)
      )),
      Promise.all(chunkArray(familyGroupIds, 50).map(c =>
        serviceSupabase
          .from('invoices')
          .select('*')
          .eq('tenant_id', tenantId)
          .in('group_id', c)
      ))
    ])

    jobInvsChunks.forEach((res: any) => {
      ;(res.data || []).forEach((inv: any) => {
        if (!seenFamilyInvIds.has(inv.id)) {
          seenFamilyInvIds.add(inv.id)
          familyInvoices.push(inv)
        }
      })
    })
    grpInvsChunks.forEach((res: any) => {
      ;(res.data || []).forEach((inv: any) => {
        if (!seenFamilyInvIds.has(inv.id)) {
          seenFamilyInvIds.add(inv.id)
          familyInvoices.push(inv)
        }
      })
    })
    familyInvoices.sort((a, b) => new Date(b.issued_at).getTime() - new Date(a.issued_at).getTime())
  }

  const familyInvoiceIds = familyInvoices.map(i => i.id)
  let familyPayments: any[] = []
  if (familyInvoiceIds.length > 0) {
    const payChunks = await Promise.all(
      chunkArray(familyInvoiceIds, 50).map(c =>
        serviceSupabase
          .from('payments')
          .select(`
            *,
            profiles ( full_name )
          `)
          .eq('tenant_id', tenantId)
          .in('invoice_id', c)
          .order('recorded_at', { ascending: false })
      )
    )
    payChunks.forEach((res: any) => {
      familyPayments.push(...(res.data || []))
    })
  }

  // Build payment totals per invoice across the family
  const familyInvoicePaidMap = new Map<string, number>()
  const familyInvoicePaymentsList = new Map<string, any[]>()
  familyPayments.forEach(p => {
    familyInvoicePaidMap.set(p.invoice_id, (familyInvoicePaidMap.get(p.invoice_id) || 0) + Number(p.amount))
    if (!familyInvoicePaymentsList.has(p.invoice_id)) familyInvoicePaymentsList.set(p.invoice_id, [])
    familyInvoicePaymentsList.get(p.invoice_id)!.push(p)
  })

  // Compute exact per-branch sub-account breakdown whenever sub-accounts exist
  let subAccounts: SubAccountBreakdown[] = []
  if (distinctSubNames.size > 0) {
    const invByJobId = new Map<string, any[]>()
    const invByGroupId = new Map<string, any[]>()
    familyInvoices.forEach(inv => {
      if (inv.job_id) {
        if (!invByJobId.has(inv.job_id)) invByJobId.set(inv.job_id, [])
        invByJobId.get(inv.job_id)!.push(inv)
      }
      if (inv.group_id) {
        if (!invByGroupId.has(inv.group_id)) invByGroupId.set(inv.group_id, [])
        invByGroupId.get(inv.group_id)!.push(inv)
      }
    })

    const branchMap = new Map<string, {
      name: string
      phone: string | null
      jobIds: Set<string>
      groupIds: Set<string>
      lastDate: string | null
    }>()

    allFamilyJobs.forEach((j: any) => {
      const n = (j.customer_name || '').trim()
      if (!n) return
      const key = n.toLowerCase()
      if (!branchMap.has(key)) {
        branchMap.set(key, { name: n, phone: j.customer_phone || null, jobIds: new Set(), groupIds: new Set(), lastDate: j.created_at || null })
      }
      const b = branchMap.get(key)!
      b.jobIds.add(j.id)
      if (j.group_id) b.groupIds.add(j.group_id)
      if (!b.phone && j.customer_phone) b.phone = j.customer_phone
      if (j.created_at && (!b.lastDate || new Date(j.created_at) > new Date(b.lastDate))) b.lastDate = j.created_at
    })

    allFamilyGroups.forEach((g: any) => {
      const n = (g.customer_name || '').trim()
      if (!n) return
      const key = n.toLowerCase()
      if (!branchMap.has(key)) {
        branchMap.set(key, { name: n, phone: g.customer_phone || null, jobIds: new Set(), groupIds: new Set(), lastDate: g.created_at || null })
      }
      const b = branchMap.get(key)!
      b.groupIds.add(g.id)
      if (!b.phone && g.customer_phone) b.phone = g.customer_phone
      if (g.created_at && (!b.lastDate || new Date(g.created_at) > new Date(b.lastDate))) b.lastDate = g.created_at
    })

    branchMap.forEach(b => {
      const seenInv = new Set<string>()
      let billed = 0
      let paid = 0
      let bal = 0
      let unpaidCount = 0

      const processInv = (inv: any) => {
        if (inv.is_flagged || seenInv.has(inv.id)) return
        seenInv.add(inv.id)
        const invTot = Number(inv.total || 0)
        const invPaid = familyInvoicePaidMap.get(inv.id) || 0
        const invBal = Math.max(0, Math.round((invTot - invPaid) * 100) / 100)
        billed += invTot
        paid += invPaid
        bal += invBal
        if (invBal > 0.05) unpaidCount++
      }

      b.jobIds.forEach(id => (invByJobId.get(id) || []).forEach(processInv))
      b.groupIds.forEach(id => (invByGroupId.get(id) || []).forEach(processInv))

      const parsed = parseAccountHierarchy(b.name)
      subAccounts.push({
        name: b.name,
        branchLabel: parsed.branchLabel,
        phone: b.phone,
        jobsCount: b.jobIds.size,
        invoicesCount: seenInv.size,
        unpaidInvoicesCount: unpaidCount,
        totalBilled: Math.round(billed * 100) / 100,
        totalPaid: Math.round(paid * 100) / 100,
        balance: Math.round(bal * 100) / 100,
        lastTransactionDate: b.lastDate,
      })
    })

    subAccounts.sort((a, b) => {
      if (Math.abs(a.balance - b.balance) > 0.01) return b.balance - a.balance
      if (!a.branchLabel && b.branchLabel) return -1
      if (a.branchLabel && !b.branchLabel) return 1
      return b.totalBilled - a.totalBilled
    })
  }

  // Filter down to exact account or consolidated family
  const rawJobs = allFamilyJobs.filter((j: any) =>
    isConsolidated || (j.customer_name || '').trim().toLowerCase() === trimmedName.toLowerCase()
  )
  const rawGroups = allFamilyGroups.filter((g: any) =>
    isConsolidated || (g.customer_name || '').trim().toLowerCase() === trimmedName.toLowerCase()
  )

  const jobIdSet = new Set(rawJobs.map((j: any) => j.id))
  const groupIdSet = new Set([
    ...rawJobs.map((j: any) => j.group_id).filter(Boolean),
    ...rawGroups.map((g: any) => g.id)
  ])

  const invoices = familyInvoices.filter(
    inv => (inv.job_id && jobIdSet.has(inv.job_id)) || (inv.group_id && groupIdSet.has(inv.group_id))
  )
  const scopedInvoiceIds = new Set(invoices.map(i => i.id))
  const payments = familyPayments.filter(p => p.invoice_id && scopedInvoiceIds.has(p.invoice_id))

  // Separate valid (billable) invoices from flagged (disputed/incorrect) invoices
  const validInvoices = invoices.filter((i: any) => !i.is_flagged)
  const flaggedInvoices = invoices.filter((i: any) => i.is_flagged)
  const flaggedInvoiceIds = new Set(flaggedInvoices.map((i: any) => i.id))

  // Map invoice number by ID for deposit allocation descriptions
  const invoiceNumberMap = new Map<string, string>()
  validInvoices.forEach(inv => invoiceNumberMap.set(inv.id, inv.invoice_number))

  // Enrich valid invoices with amount paid, remaining balance, status, and chronological deposits
  const enrichedValidInvoices = validInvoices.map(inv => {
    const paid = Math.round((familyInvoicePaidMap.get(inv.id) || 0) * 100) / 100
    const total = Number(inv.total)
    const balance = Math.max(0, Math.round((total - paid) * 100) / 100)
    const computedStatus = balance <= 0.009 ? 'paid' : paid > 0.009 ? 'partial' : 'unpaid'

    // Build chronological deposit trail for this specific invoice
    const rawInvPays = [...(familyInvoicePaymentsList.get(inv.id) || [])].sort(
      (a, b) => new Date(a.recorded_at).getTime() - new Date(b.recorded_at).getTime()
    )
    let invRunningBal = total
    const invoiceDeposits = rawInvPays.map((p: any, idx: number) => {
      const amt = Math.round(Number(p.amount || 0) * 100) / 100
      invRunningBal = Math.max(0, Math.round((invRunningBal - amt) * 100) / 100)
      const meta = parseDepositMetadata(p.notes)
      return {
        id: p.id,
        depositIndex: idx + 1,
        amount: amt,
        method: p.method,
        reference: p.reference,
        recorded_at: p.recorded_at,
        recordedBy: p.profiles?.full_name || 'Accounts Staff',
        parentDepositTotal: meta.totalDeposit,
        cleanNotes: meta.cleanNotes,
        balanceAfter: invRunningBal,
      }
    })

    return {
      ...inv,
      status: computedStatus,
      total,
      amount_paid: paid,
      balance_due: balance,
      payments: invoiceDeposits,
    }
  })

  // Enrich flagged invoices for transparency
  const enrichedFlaggedInvoices = flaggedInvoices.map(inv => {
    const paid = Math.round((familyInvoicePaidMap.get(inv.id) || 0) * 100) / 100
    const total = Number(inv.total)
    const balance = Math.max(0, Math.round((total - paid) * 100) / 100)
    return {
      ...inv,
      total,
      amount_paid: paid,
      balance_due: balance
    }
  })

  // Exclude payments tied directly to flagged invoices from client's regular statement ledger
  const validPayments = payments.filter(p => !p.invoice_id || !flaggedInvoiceIds.has(p.invoice_id))

  // Group payments into logical client deposits (showing exact deposit paid BEFORE invoice deductions)
  const groupedDeposits = groupPaymentsIntoDeposits(validPayments, invoiceNumberMap)

  // 5. Build Unified Chronological Ledger using valid invoices and grouped client deposits
  const rawLedger: StatementLedgerItem[] = []

  enrichedValidInvoices.forEach(inv => {
    rawLedger.push({
      id: `inv-${inv.id}`,
      date: inv.issued_at,
      type: 'invoice',
      reference: inv.invoice_number,
      description: `Invoice issued (${inv.status})`,
      debit: Number(inv.total),
      credit: 0,
      runningBalance: 0,
      status: inv.status
    })
  })

  groupedDeposits.forEach(dep => {
    const invRefs = dep.allocations.map(a => a.invoiceNumber)
    const refSummary =
      dep.reference ||
      (invRefs.length === 1 ? invRefs[0] : `${invRefs.length} Invoices`)
    const desc =
      dep.allocations.length > 1
        ? `Deposit received via ${dep.method.toUpperCase()} — deducted across ${dep.allocations.length} invoices${dep.cleanNotes ? ` (${dep.cleanNotes})` : ''}`
        : `Deposit / Payment received via ${dep.method.toUpperCase()} on ${invRefs[0]}${dep.cleanNotes ? ` - ${dep.cleanNotes}` : ''}`

    rawLedger.push({
      id: dep.allocations.length === 1 ? `pay-${dep.allocations[0].paymentId}` : dep.id,
      date: dep.date,
      type: 'payment',
      reference: refSummary,
      description: desc,
      debit: 0,
      credit: dep.totalDeposit,
      runningBalance: 0,
      paymentMethod: dep.method,
      recordedBy: dep.recordedBy,
      isDeposit: true,
      depositBatchId: dep.batchId,
      allocations: dep.allocations.map(a => ({
        paymentId: a.paymentId,
        invoiceId: a.invoiceId,
        invoiceNumber: a.invoiceNumber,
        amount: a.amount,
      })),
    })
  })

  // Sort ascending chronologically to compute exact running balance before & after every deposit
  rawLedger.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())

  const depositBalanceMap = new Map<string, { before: number; after: number }>()
  let runningBalance = 0
  rawLedger.forEach(item => {
    const before = Math.round(runningBalance * 100) / 100
    runningBalance += item.debit - item.credit
    const after = Math.round(runningBalance * 100) / 100
    item.balanceBefore = before
    item.runningBalance = after
    if (item.type === 'payment') {
      depositBalanceMap.set(item.id, { before, after })
    }
  })

  // Attach balanceBefore & balanceAfter onto each deposit record (newest first for display)
  const enrichedDeposits = groupedDeposits
    .map(dep => {
      const ledgerKey = dep.allocations.length === 1 ? `pay-${dep.allocations[0].paymentId}` : dep.id
      const bal = depositBalanceMap.get(ledgerKey)
      return {
        ...dep,
        balanceBefore: bal?.before,
        balanceAfter: bal?.after,
      }
    })
    .reverse()

  // Optional date filtering
  let filteredLedger = rawLedger
  let filteredInvoices = enrichedValidInvoices
  let filteredPayments = validPayments
  let filteredDeposits = enrichedDeposits
  let filteredJobs = rawJobs

  if (options?.fromDate) {
    const fromTime = new Date(options.fromDate).getTime()
    filteredLedger = filteredLedger.filter(l => new Date(l.date).getTime() >= fromTime)
    filteredInvoices = filteredInvoices.filter(i => new Date(i.issued_at).getTime() >= fromTime)
    filteredPayments = filteredPayments.filter(p => new Date(p.recorded_at).getTime() >= fromTime)
    filteredDeposits = filteredDeposits.filter(d => new Date(d.date).getTime() >= fromTime)
    filteredJobs = filteredJobs.filter((j: any) => new Date(j.created_at).getTime() >= fromTime)
  }

  if (options?.toDate) {
    const toTime = new Date(options.toDate).getTime()
    filteredLedger = filteredLedger.filter(l => new Date(l.date).getTime() <= toTime)
    filteredInvoices = filteredInvoices.filter(i => new Date(i.issued_at).getTime() <= toTime)
    filteredPayments = filteredPayments.filter(p => new Date(p.recorded_at).getTime() <= toTime)
    filteredDeposits = filteredDeposits.filter(d => new Date(d.date).getTime() <= toTime)
    filteredJobs = filteredJobs.filter((j: any) => new Date(j.created_at).getTime() <= toTime)
  }

  // Reverse ledger for display (most recent on top)
  const displayLedger = [...filteredLedger].reverse()

  const totalBilled = filteredInvoices.reduce((sum, inv) => sum + Number(inv.total), 0)
  const totalPaid = filteredPayments.reduce((sum, p) => sum + Number(p.amount), 0)
  // Sum actual unpaid balance per invoice so an overpayment/duplicate payment on one invoice never hides unpaid invoices
  const balance = Math.round(
    filteredInvoices.reduce((sum, inv) => sum + Number(inv.balance_due || 0), 0) * 100
  ) / 100
  const overpaidInvoices = filteredInvoices.filter(inv => Number(inv.amount_paid || 0) - Number(inv.total || 0) > 0.05)
  const overpaymentCredit = Math.round(
    overpaidInvoices.reduce((sum, inv) => sum + Math.max(0, Number(inv.amount_paid || 0) - Number(inv.total || 0)), 0) * 100
  ) / 100
  const flaggedTotal = Math.round(enrichedFlaggedInvoices.reduce((sum, inv) => sum + Number(inv.total || 0), 0) * 100) / 100

  const primaryJob = rawJobs[0]
  const primaryGroup = rawGroups[0]

  return {
    customerName: primaryJob?.customer_name || primaryGroup?.customer_name || trimmedName,
    customerPhone: options?.customerPhone || primaryJob?.customer_phone || primaryGroup?.customer_phone || null,
    source: primaryJob?.source || primaryGroup?.source || 'walk_in',
    isConsolidated,
    subAccountsCount: distinctSubNames.size,
    subAccountNames: Array.from(distinctSubNames),
    subAccounts,
    deposits: filteredDeposits,
    summary: {
      totalBilled: Math.round(totalBilled * 100) / 100,
      totalPaid: Math.round(totalPaid * 100) / 100,
      balance,
      jobsCount: filteredJobs.length,
      invoicesCount: filteredInvoices.length,
      paymentsCount: filteredPayments.length,
      depositsCount: filteredDeposits.length,
      flaggedInvoicesCount: enrichedFlaggedInvoices.length,
      flaggedInvoicesTotal: flaggedTotal,
      overpaidInvoicesCount: overpaidInvoices.length,
      overpaymentCredit,
      firstTransactionDate: rawLedger[0]?.date || null,
      lastTransactionDate: rawLedger[rawLedger.length - 1]?.date || null
    },
    ledger: displayLedger,
    invoices: filteredInvoices,
    flaggedInvoices: enrichedFlaggedInvoices,
    payments: filteredPayments,
    jobs: filteredJobs
  }
}

/**
 * Bulk settles all outstanding unpaid/partial invoices for a customer at a go (FIFO).
 */
export async function settleCustomerBalanceAction({
  customerName,
  customerPhone,
  amount,
  method,
  reference,
  notes,
  releaseToPrintRoom = true,
  exactMatch = true
}: {
  customerName: string
  customerPhone?: string | null
  amount: number
  method: PaymentMethod
  reference?: string
  notes?: string
  releaseToPrintRoom?: boolean
  exactMatch?: boolean
}): Promise<{
  success?: boolean
  error?: string
  invoicesSettledCount?: number
  totalSettled?: number
  remainingBalance?: number
}> {
  try {
    const { user, tenantId, role } = await getAuthContext()

  if (!['admin', 'accountant'].includes(role)) {
    return { error: 'Insufficient permissions. Only finance staff (accountants and admins) can settle arrears balances.' }
  }

  const trimmedName = customerName?.trim()
  if (!trimmedName) {
    return { error: 'Customer name is required' }
  }

  if (isNaN(amount) || amount <= 0) {
    return { error: 'Payment amount must be greater than zero' }
  }

  const serviceSupabase = createServiceClient()
  const supabase = await createClient()

  // 1. Fetch all matching jobs for customer in this tenant (trim-resilient exact matching)
  const [jobsRes, groupsRes] = await Promise.all([
    serviceSupabase
      .from('jobs')
      .select('id, group_id, status, customer_name')
      .eq('tenant_id', tenantId)
      .ilike('customer_name', `%${trimmedName}%`),
    serviceSupabase
      .from('job_groups')
      .select('id, customer_name')
      .eq('tenant_id', tenantId)
      .ilike('customer_name', `%${trimmedName}%`)
  ])

  if (jobsRes.error) {
    console.error('Error fetching jobs for customer balance settlement:', jobsRes.error)
    return { error: 'Database error fetching customer orders.' }
  }

  const rawJobs = ((jobsRes.data as any[]) || []).filter((j: any) =>
    !exactMatch || (j.customer_name || '').trim().toLowerCase() === trimmedName.toLowerCase()
  )
  const rawGroups = ((groupsRes.data as any[]) || []).filter((g: any) =>
    !exactMatch || (g.customer_name || '').trim().toLowerCase() === trimmedName.toLowerCase()
  )

  const jobIds = rawJobs.map((j: any) => j.id)
  const groupIds = Array.from(new Set([
    ...rawJobs.map((j: any) => j.group_id).filter(Boolean),
    ...rawGroups.map((g: any) => g.id)
  ]))

  if (jobIds.length === 0 && groupIds.length === 0) {
    return { error: 'No orders or invoices found for this customer.' }
  }

  // 2. Fetch all invoices for this customer in safe parallel chunks
  const [jobInvsChunks, grpInvsChunks] = await Promise.all([
    Promise.all(chunkArray(jobIds, 50).map(c =>
      serviceSupabase
        .from('invoices')
        .select('id, invoice_number, total, status, is_flagged, issued_at, job_id, group_id')
        .eq('tenant_id', tenantId)
        .in('job_id', c)
    )),
    Promise.all(chunkArray(groupIds, 50).map(c =>
      serviceSupabase
        .from('invoices')
        .select('id, invoice_number, total, status, is_flagged, issued_at, job_id, group_id')
        .eq('tenant_id', tenantId)
        .in('group_id', c)
    ))
  ])

  const seenCandidateIds = new Set<string>()
  const allCustomerInvoices: any[] = []

  jobInvsChunks.forEach((res: any) => {
    ;(res.data || []).forEach((inv: any) => {
      if (!seenCandidateIds.has(inv.id)) {
        seenCandidateIds.add(inv.id)
        allCustomerInvoices.push(inv)
      }
    })
  })
  grpInvsChunks.forEach((res: any) => {
    ;(res.data || []).forEach((inv: any) => {
      if (!seenCandidateIds.has(inv.id)) {
        seenCandidateIds.add(inv.id)
        allCustomerInvoices.push(inv)
      }
    })
  })

  allCustomerInvoices.sort((a, b) => new Date(a.issued_at).getTime() - new Date(b.issued_at).getTime())

  // Filter out flagged invoices and invoices whose jobs are all cancelled
  const cancelledJobIds = new Set(rawJobs.filter((j: any) => j.status === 'cancelled').map((j: any) => j.id))
  const candidateInvoices: any[] = allCustomerInvoices.filter((inv: any) => {
    if (inv.is_flagged) return false
    if (inv.job_id && cancelledJobIds.has(inv.job_id)) return false
    if (inv.group_id) {
      const groupJobs = rawJobs.filter((j: any) => j.group_id === inv.group_id)
      if (groupJobs.length > 0 && groupJobs.every((j: any) => j.status === 'cancelled')) return false
    }
    return true
  })

  const invoiceIds = candidateInvoices.map((i: any) => i.id)
  if (invoiceIds.length === 0) {
    return { error: 'This customer has zero outstanding unpaid invoices.' }
  }

  // 3. Fetch all payments for these invoices in parallel chunks
  const payChunks = await Promise.all(
    chunkArray(invoiceIds, 50).map(c =>
      serviceSupabase
        .from('payments')
        .select('invoice_id, amount')
        .eq('tenant_id', tenantId)
        .in('invoice_id', c)
    )
  )

  const paidPerInvoice = new Map<string, number>()
  payChunks.forEach((res: any) => {
    ;(res.data || []).forEach((p: any) => {
      paidPerInvoice.set(p.invoice_id, (paidPerInvoice.get(p.invoice_id) || 0) + Number(p.amount))
    })
  })

  // Auto-heal any invoice whose status is 'unpaid'/'partial' even though balance_due <= 0
  for (const inv of candidateInvoices) {
    const paid = paidPerInvoice.get(inv.id) || 0
    const total = Number(inv.total)
    const balanceDue = Math.max(0, Math.round((total - paid) * 100) / 100)
    if (balanceDue <= 0.009 && inv.status !== 'paid') {
      await (serviceSupabase as any).from('invoices').update({ status: 'paid' }).eq('id', inv.id)
    }
  }

  // Calculate remaining balance per invoice and filter to those with balance > 0
  const actionableInvoices = candidateInvoices
    .map((inv: any) => {
      const paid = paidPerInvoice.get(inv.id) || 0
      const total = Number(inv.total)
      const balanceDue = Math.max(0, Math.round((total - paid) * 100) / 100)
      return {
        ...inv,
        total,
        amount_paid: paid,
        balance_due: balanceDue
      }
    })
    .filter((inv: any) => inv.balance_due > 0.009)
    // Sort oldest first (FIFO)
    .sort((a: any, b: any) => new Date(a.issued_at).getTime() - new Date(b.issued_at).getTime())

  const totalOutstanding = actionableInvoices.reduce((sum: number, inv: any) => sum + inv.balance_due, 0)
  const roundedTotalOutstanding = Math.round(totalOutstanding * 100) / 100

  if (actionableInvoices.length === 0 || roundedTotalOutstanding <= 0.009) {
    return { error: 'No outstanding balance remaining to settle.' }
  }

  if (amount > roundedTotalOutstanding + 0.05) {
    return { error: `Amount cannot exceed total outstanding balance of ₵${roundedTotalOutstanding.toFixed(2)}.` }
  }

  // 5. Allocate payment across invoices FIFO
  const depositBatchId = buildDepositBatchId()
  const totalDepositAmount = Math.round(Math.min(amount, roundedTotalOutstanding) * 100) / 100
  let remainingToAllocate = totalDepositAmount
  let settledCount = 0
  let totalAllocated = 0

  for (const inv of actionableInvoices) {
    if (remainingToAllocate <= 0.009) break

    const paymentForThisInvoice = Math.min(remainingToAllocate, inv.balance_due)
    const roundedPayment = Math.round(paymentForThisInvoice * 100) / 100

    if (roundedPayment <= 0.009) continue

    const paymentNotes = formatDepositPaymentNote({
      totalDeposit: totalDepositAmount,
      batchId: depositBatchId,
      customerName: trimmedName,
      userNotes: notes,
    })

    // If this invoice had status = 'paid' in the DB despite having a balance_due > 0,
    // heal its status first so the RPC record_payment does not reject it.
    if (inv.status === 'paid') {
      await (serviceSupabase as any)
        .from('invoices')
        .update({ status: inv.amount_paid > 0.009 ? 'partial' : 'unpaid' })
        .eq('id', inv.id)
    }

    // Attempt RPC first
    const { error: rpcError } = await supabase.rpc('record_payment', {
      p_invoice_id: inv.id,
      p_amount: roundedPayment,
      p_method: method,
      p_reference: reference || null,
      p_notes: paymentNotes
    } as any)

    if (rpcError) {
      console.warn(`RPC record_payment failed for invoice ${inv.invoice_number}, using service fallback:`, rpcError.message)

      // Resilient service fallback:
      // 1. Insert payment
      const { error: insertPayErr } = await (serviceSupabase as any)
        .from('payments')
        .insert({
          tenant_id: tenantId,
          invoice_id: inv.id,
          job_id: inv.job_id,
          amount: roundedPayment,
          method: method,
          reference: reference || null,
          notes: paymentNotes,
          recorded_by: user.id,
          recorded_at: new Date().toISOString()
        })

      if (insertPayErr) {
        console.error('Service fallback payment insert error:', insertPayErr)
        return { error: `Failed to record payment for invoice ${inv.invoice_number}: ${insertPayErr.message}` }
      }

      // 2. Update invoice status
      const newPaidTotal = inv.amount_paid + roundedPayment
      const isPaid = newPaidTotal >= (inv.total - 0.009)
      await (serviceSupabase as any)
        .from('invoices')
        .update({ status: isPaid ? 'paid' : 'partial' })
        .eq('id', inv.id)

      // 3. Update job statuses if fully paid
      if (isPaid) {
        if (inv.job_id) {
          const { data: jobData } = await (serviceSupabase as any)
            .from('jobs')
            .select('status')
            .eq('id', inv.job_id)
            .single()

          if (jobData?.status === 'awaiting_payment') {
            await (serviceSupabase as any)
              .from('jobs')
              .update({ status: 'paid_released', updated_at: new Date().toISOString() })
              .eq('id', inv.job_id)

            await (serviceSupabase as any).from('job_status_events').insert({
              tenant_id: tenantId,
              job_id: inv.job_id,
              from_status: 'awaiting_payment',
              to_status: 'paid_released',
              actor_id: user.id,
              notes: `Customer balance cleared: ${method} ${reference ? 'ref: ' + reference : ''}`
            })
          }
        }

        if (inv.group_id) {
          const { data: groupJobs } = await (serviceSupabase as any)
            .from('jobs')
            .select('id')
            .eq('group_id', inv.group_id)
            .eq('tenant_id', tenantId)
            .eq('status', 'awaiting_payment')

          if (groupJobs && groupJobs.length > 0) {
            await (serviceSupabase as any)
              .from('jobs')
              .update({ status: 'paid_released', updated_at: new Date().toISOString() })
              .eq('group_id', inv.group_id)
              .eq('tenant_id', tenantId)
              .eq('status', 'awaiting_payment')

            const events = groupJobs.map((gj: any) => ({
              tenant_id: tenantId,
              job_id: gj.id,
              from_status: 'awaiting_payment',
              to_status: 'paid_released',
              actor_id: user.id,
              notes: `Customer group balance cleared: ${method} ${reference ? 'ref: ' + reference : ''}`
            }))
            await (serviceSupabase as any).from('job_status_events').insert(events)
          }
        }
      }
    }

    // Release to production queue if requested
    if (releaseToPrintRoom) {
      try {
        if (inv.group_id) {
          await releaseJobGroupAction(inv.group_id, 'Bulk settlement: released to print room')
        } else if (inv.job_id) {
          await supabase.rpc('transition_job_status', {
            p_job_id: inv.job_id,
            p_to_status: 'paid_released',
            p_notes: 'Bulk settlement: released to print room'
          } as any)
        }
      } catch (relErr) {
        console.warn('Warning: Auto-releasing job to print room:', relErr)
      }
    }

    remainingToAllocate = Math.round((remainingToAllocate - roundedPayment) * 100) / 100
    totalAllocated = Math.round((totalAllocated + roundedPayment) * 100) / 100
    settledCount++
  }

  invalidateCustomersDirectoryCache(tenantId)
  revalidatePath('/dashboard/admin/clients')
  revalidatePath('/dashboard/finance')
  revalidatePath('/dashboard/jobs')
  revalidatePath('/dashboard/queue')
  revalidatePath('/print/finance-report')
  revalidatePath('/print/customer-statement')

    return {
      success: true,
      invoicesSettledCount: settledCount,
      totalSettled: totalAllocated,
      remainingBalance: Math.max(0, Math.round((roundedTotalOutstanding - totalAllocated) * 100) / 100)
    }
  } catch (err: any) {
    console.error('Fatal error in settleCustomerBalanceAction:', err)
    return { error: err.message || 'Unexpected server error settling balance' }
  }
}

export interface CustomerArrearsSummary {
  customerName: string
  customerPhone: string | null
  totalArrears: number
  otherInvoicesCount: number
  otherInvoicesBalance: number
  totalUnpaidInvoicesCount: number
  unpaidInvoices: Array<{
    id: string
    invoice_number: string
    issued_at: string
    total: number
    amount_paid: number
    balance_due: number
    status: string
    job_id?: string | null
    group_id?: string | null
  }>
}

/**
 * Retrieves the outstanding debt/arrears for a customer across all their jobs/invoices.
 * Used on the Job Payment screen to alert Front Desk of prior unpaid orders.
 */
export async function getCustomerArrearsAction(
  customerName: string,
  currentInvoiceId?: string,
  options?: { exactMatch?: boolean }
): Promise<CustomerArrearsSummary | null> {
  const trimmed = customerName?.trim()
  if (!trimmed) return null

  const exact = options?.exactMatch ?? true

  try {
    const { tenantId } = await getAuthContext()
    const serviceSupabase = createServiceClient()

    // 1. Fetch matching jobs and groups in parallel (trim-resilient exact matching)
    const [jobsRes, groupsRes] = await Promise.all([
      serviceSupabase
        .from('jobs')
        .select('id, group_id, customer_phone, status, customer_name')
        .eq('tenant_id', tenantId)
        .ilike('customer_name', `%${trimmed}%`),
      serviceSupabase
        .from('job_groups')
        .select('id, customer_phone, customer_name')
        .eq('tenant_id', tenantId)
        .ilike('customer_name', `%${trimmed}%`)
    ])

    if (jobsRes.error) {
      console.error('Error fetching jobs for customer arrears:', jobsRes.error)
      return null
    }

    const rawJobs = ((jobsRes.data as any[]) || []).filter((j: any) =>
      !exact || (j.customer_name || '').trim().toLowerCase() === trimmed.toLowerCase()
    )
    const rawGroups = ((groupsRes.data as any[]) || []).filter((g: any) =>
      !exact || (g.customer_name || '').trim().toLowerCase() === trimmed.toLowerCase()
    )

    const jobIds = rawJobs.map((j: any) => j.id)
    const groupIds = Array.from(new Set([
      ...rawJobs.map((j: any) => j.group_id).filter(Boolean),
      ...rawGroups.map((g: any) => g.id)
    ]))

    if (jobIds.length === 0 && groupIds.length === 0) {
      return {
        customerName: trimmed,
        customerPhone: null,
        totalArrears: 0,
        otherInvoicesCount: 0,
        otherInvoicesBalance: 0,
        totalUnpaidInvoicesCount: 0,
        unpaidInvoices: []
      }
    }

    // 2. Fetch all invoices in safe parallel chunks
    const [jobInvsChunks, grpInvsChunks] = await Promise.all([
      Promise.all(chunkArray(jobIds, 50).map(c =>
        serviceSupabase
          .from('invoices')
          .select('id, invoice_number, total, status, is_flagged, issued_at, job_id, group_id')
          .eq('tenant_id', tenantId)
          .in('job_id', c)
      )),
      Promise.all(chunkArray(groupIds, 50).map(c =>
        serviceSupabase
          .from('invoices')
          .select('id, invoice_number, total, status, is_flagged, issued_at, job_id, group_id')
          .eq('tenant_id', tenantId)
          .in('group_id', c)
      ))
    ])

    const seenIds = new Set<string>()
    const allInvoices: any[] = []

    jobInvsChunks.forEach((res: any) => {
      ;(res.data || []).forEach((inv: any) => {
        if (!seenIds.has(inv.id)) {
          seenIds.add(inv.id)
          allInvoices.push(inv)
        }
      })
    })
    grpInvsChunks.forEach((res: any) => {
      ;(res.data || []).forEach((inv: any) => {
        if (!seenIds.has(inv.id)) {
          seenIds.add(inv.id)
          allInvoices.push(inv)
        }
      })
    })

    allInvoices.sort((a, b) => new Date(a.issued_at).getTime() - new Date(b.issued_at).getTime())

    const cancelledJobIds = new Set(rawJobs.filter((j: any) => j.status === 'cancelled').map((j: any) => j.id))
    const invoices = allInvoices.filter((inv: any) => {
      if (inv.is_flagged) return false
      if (inv.job_id && cancelledJobIds.has(inv.job_id)) return false
      if (inv.group_id) {
        const groupJobs = rawJobs.filter((j: any) => j.group_id === inv.group_id)
        if (groupJobs.length > 0 && groupJobs.every((j: any) => j.status === 'cancelled')) return false
      }
      return true
    })

    if (invoices.length === 0) {
      return {
        customerName: trimmed,
        customerPhone: rawJobs[0]?.customer_phone || rawGroups[0]?.customer_phone || null,
        totalArrears: 0,
        otherInvoicesCount: 0,
        otherInvoicesBalance: 0,
        totalUnpaidInvoicesCount: 0,
        unpaidInvoices: []
      }
    }

    const invoiceIds = invoices.map((i: any) => i.id)

    // 3. Fetch payments in parallel chunks
    const payChunks = await Promise.all(
      chunkArray(invoiceIds, 50).map(c =>
        serviceSupabase
          .from('payments')
          .select('invoice_id, amount')
          .eq('tenant_id', tenantId)
          .in('invoice_id', c)
      )
    )

    const paidMap = new Map<string, number>()
    payChunks.forEach((res: any) => {
      ;(res.data || []).forEach((p: any) => {
        paidMap.set(p.invoice_id, (paidMap.get(p.invoice_id) || 0) + Number(p.amount))
      })
    })

    // 5. Calculate balance_due per invoice
    const actionable = invoices
      .map((inv: any) => {
        const paid = paidMap.get(inv.id) || 0
        const total = Number(inv.total)
        const balanceDue = Math.max(0, Math.round((total - paid) * 100) / 100)
        return {
          id: inv.id,
          invoice_number: inv.invoice_number,
          issued_at: inv.issued_at,
          total,
          amount_paid: paid,
          balance_due: balanceDue,
          status: balanceDue <= 0.009 ? 'paid' : (paid > 0.009 ? 'partial' : 'unpaid'),
          job_id: inv.job_id,
          group_id: inv.group_id
        }
      })
      .filter((inv: any) => inv.balance_due > 0.009)
      .sort((a: any, b: any) => new Date(a.issued_at).getTime() - new Date(b.issued_at).getTime())

    const totalArrears = Math.round(actionable.reduce((sum: number, i: any) => sum + i.balance_due, 0) * 100) / 100

    // Filter other invoices excluding currentInvoiceId
    const otherInvoices = currentInvoiceId 
      ? actionable.filter((i: any) => i.id !== currentInvoiceId)
      : actionable

    const otherInvoicesBalance = Math.round(otherInvoices.reduce((sum: number, i: any) => sum + i.balance_due, 0) * 100) / 100

    return {
      customerName: trimmed,
      customerPhone: rawJobs[0]?.customer_phone || rawGroups[0]?.customer_phone || null,
      totalArrears,
      otherInvoicesCount: otherInvoices.length,
      otherInvoicesBalance,
      totalUnpaidInvoicesCount: actionable.length,
      unpaidInvoices: actionable
    }
  } catch (err) {
    console.error('Error in getCustomerArrearsAction:', err)
    return null
  }
}


