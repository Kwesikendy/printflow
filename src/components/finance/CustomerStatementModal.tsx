'use client'

import { useState, useEffect, useTransition } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import {
  X, Printer, Phone, CheckCircle, CheckCircle2, AlertCircle, FileText,
  CreditCard, ArrowDownRight, ArrowUpRight, TrendingUp,
  Receipt, Package, ExternalLink, Loader2, Filter, Building2, ArrowLeft
} from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { StatusBadge } from '@/components/ui/StatusBadge'
import { formatCurrency, formatDateTime, formatDate, PAYMENT_METHOD_LABELS, SOURCE_LABELS } from '@/lib/utils'
import { getCustomerFinancialStatement, type CustomerStatementData } from '@/app/actions/finance'
import { EditInvoiceModal } from './EditInvoiceModal'
import { RecordPaymentModal } from './RecordPaymentModal'
import { SettleCustomerBalanceModal } from './SettleCustomerBalanceModal'
import { AdminPaymentCorrectionModal } from './AdminPaymentCorrectionModal'
import Link from 'next/link'
import { startOfMonth, endOfMonth, subMonths, startOfYear } from 'date-fns'

type StatementTab = 'ledger' | 'invoices' | 'payments' | 'jobs' | 'subaccounts'

interface CustomerStatementModalProps {
  customerName: string | null
  customerPhone?: string | null
  isOpen: boolean
  onClose: () => void
  userRole?: string
  onCustomerUpdated?: () => void
  defaultConsolidated?: boolean
  defaultTab?: StatementTab
}

export function CustomerStatementModal({
  customerName,
  customerPhone,
  isOpen,
  onClose,
  userRole,
  onCustomerUpdated,
  defaultConsolidated = false,
  defaultTab = 'ledger',
}: CustomerStatementModalProps) {
  const [activeCustomerName, setActiveCustomerName] = useState<string | null>(customerName)
  const [activeCustomerPhone, setActiveCustomerPhone] = useState<string | null | undefined>(customerPhone)
  const [parentBreadcrumb, setParentBreadcrumb] = useState<{ name: string; phone?: string | null } | null>(null)

  const [statement, setStatement] = useState<CustomerStatementData | null>(null)
  const [loading, setLoading] = useState(false)
  const [activeTab, setActiveTab] = useState<StatementTab>(defaultTab)
  const [dateFilter, setDateFilter] = useState<'all' | 'this_month' | 'last_month' | 'this_year'>('all')
  const [isConsolidated, setIsConsolidated] = useState(defaultConsolidated)
  const [isSettleModalOpen, setIsSettleModalOpen] = useState(false)
  const [isPending, startTransition] = useTransition()

  // Sync props when modal opens or changes target customer
  useEffect(() => {
    if (isOpen && customerName) {
      setActiveCustomerName(customerName)
      setActiveCustomerPhone(customerPhone)
      setParentBreadcrumb(null)
      setIsConsolidated(Boolean(defaultConsolidated))
      setActiveTab(defaultTab || 'ledger')
    } else if (!isOpen) {
      setStatement(null)
      setParentBreadcrumb(null)
      setIsConsolidated(false)
    }
  }, [isOpen, customerName, customerPhone, defaultConsolidated, defaultTab])

  const fetchStatementData = (targetName = activeCustomerName, targetPhone = activeCustomerPhone, targetConsolidated = isConsolidated) => {
    if (!targetName) return
    setLoading(true)
    let fromDate: string | undefined
    let toDate: string | undefined

    const now = new Date()
    if (dateFilter === 'this_month') {
      fromDate = startOfMonth(now).toISOString()
      toDate = endOfMonth(now).toISOString()
    } else if (dateFilter === 'last_month') {
      const lastMonthDate = subMonths(now, 1)
      fromDate = startOfMonth(lastMonthDate).toISOString()
      toDate = endOfMonth(lastMonthDate).toISOString()
    } else if (dateFilter === 'this_year') {
      fromDate = startOfYear(now).toISOString()
    }

    startTransition(async () => {
      try {
        const data = await getCustomerFinancialStatement(targetName, {
          customerPhone: targetPhone,
          fromDate,
          toDate,
          consolidated: targetConsolidated,
        })
        setStatement(data)
      } catch (err) {
        console.error('Error fetching statement:', err)
      } finally {
        setLoading(false)
      }
    })
  }

  useEffect(() => {
    if (!isOpen || !activeCustomerName) return
    fetchStatementData(activeCustomerName, activeCustomerPhone, isConsolidated)
  }, [isOpen, activeCustomerName, activeCustomerPhone, dateFilter, isConsolidated])

  if (!isOpen || !activeCustomerName) return null

  const hasOutstanding = (statement?.summary?.balance ?? 0) > 0.05
  const hasSubAccounts = Boolean(statement?.subAccounts && statement.subAccounts.length > 0)
  const depositsList = statement?.deposits || []
  const printUrl = `/print/customer-statement?customer=${encodeURIComponent(activeCustomerName)}${
    activeCustomerPhone ? `&phone=${encodeURIComponent(activeCustomerPhone)}` : ''
  }${dateFilter !== 'all' ? `&period=${dateFilter}` : ''}${isConsolidated ? '&consolidated=1' : ''}`

  const handleDrillIntoSubAccount = (subName: string, subPhone?: string | null) => {
    if (activeCustomerName && !parentBreadcrumb) {
      setParentBreadcrumb({ name: activeCustomerName, phone: activeCustomerPhone })
    }
    setIsConsolidated(false)
    setActiveTab('ledger')
    setActiveCustomerName(subName)
    setActiveCustomerPhone(subPhone)
  }

  const handleBackToParent = () => {
    if (!parentBreadcrumb) return
    const p = parentBreadcrumb
    setParentBreadcrumb(null)
    setActiveCustomerName(p.name)
    setActiveCustomerPhone(p.phone)
    setIsConsolidated(true)
    setActiveTab('subaccounts')
  }

  const tabs: Array<{ id: StatementTab; label: string; icon: any; count: number }> = [
    ...(hasSubAccounts
      ? [{ id: 'subaccounts' as const, label: 'Sub-Accounts', icon: Building2, count: statement?.subAccounts?.length || 0 }]
      : []),
    { id: 'ledger', label: 'Statement of Account (Ledger)', icon: Receipt, count: statement?.ledger.length || 0 },
    { id: 'invoices', label: 'Invoices & Deposits', icon: FileText, count: statement?.invoices.length || 0 },
    { id: 'payments', label: 'Deposits & Payments', icon: CreditCard, count: depositsList.length || statement?.payments.length || 0 },
    { id: 'jobs', label: 'Job Orders', icon: Package, count: statement?.jobs.length || 0 },
  ]

  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 md:p-8 overflow-y-auto">
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
          className="fixed inset-0 bg-slate-950/60 transition-opacity"
        />

        <motion.div
          initial={{ opacity: 0, scale: 0.96, y: 16 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.96, y: 16 }}
          transition={{ duration: 0.2, ease: 'easeOut' }}
          className="relative bg-white w-full max-w-5xl rounded-3xl shadow-2xl border border-slate-200/80 overflow-hidden flex flex-col max-h-[92vh] z-10"
        >
          {/* Header */}
          <div className="p-6 sm:p-8 border-b border-slate-200/80 bg-white">
            {parentBreadcrumb && (
              <button
                type="button"
                onClick={handleBackToParent}
                className="mb-3 inline-flex items-center gap-1.5 text-xs font-bold text-sky-700 hover:text-sky-900 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Back to {parentBreadcrumb.name} (Consolidated)
              </button>
            )}

            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
              <div className="flex items-start sm:items-center gap-4">
                <div className="w-14 h-14 rounded-2xl bg-slate-900 text-white flex items-center justify-center font-black text-2xl font-heading shadow-xs shrink-0">
                  {activeCustomerName.charAt(0).toUpperCase()}
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h1 className="text-2xl font-black text-slate-900 tracking-tight font-heading">
                      {isConsolidated ? `${activeCustomerName} (Consolidated)` : activeCustomerName}
                    </h1>
                    {hasOutstanding ? (
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-amber-50 text-amber-700 border border-amber-200">
                        <AlertCircle className="w-3.5 h-3.5" />
                        Outstanding: {formatCurrency(statement?.summary.balance ?? 0)}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                        <CheckCircle className="w-3.5 h-3.5" />
                        Account Settled
                      </span>
                    )}
                    {statement?.source && (
                      <span className="inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-semibold bg-slate-100 text-slate-600 uppercase tracking-wider">
                        {SOURCE_LABELS[statement.source as keyof typeof SOURCE_LABELS] || statement.source}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-4 text-xs font-medium text-slate-500 mt-1">
                    {activeCustomerPhone && (
                      <span className="flex items-center gap-1">
                        <Phone className="w-3.5 h-3.5 text-slate-400" />
                        {activeCustomerPhone}
                      </span>
                    )}
                    <span>Customer Financial Statement &amp; Deposit Ledger</span>
                  </div>
                </div>
              </div>

              {/* Header Actions */}
              <div className="flex items-center gap-2 self-stretch sm:self-auto justify-end">
                {hasOutstanding && !isConsolidated && (
                  <Button
                    variant="success"
                    onClick={() => setIsSettleModalOpen(true)}
                    className="shadow-sm cursor-pointer font-bold text-xs sm:text-sm py-2 px-3.5"
                  >
                    <CheckCircle2 className="w-4 h-4 mr-1.5" />
                    Record Deposit / Pay ({formatCurrency(statement?.summary.balance ?? 0)})
                  </Button>
                )}
                <Link href={printUrl} target="_blank">
                  <Button variant="outline" className="shadow-xs cursor-pointer font-semibold bg-white hover:bg-slate-50 text-slate-700 border-slate-200">
                    <Printer className="w-4 h-4 mr-2" />
                    Print Statement
                  </Button>
                </Link>
                <button
                  type="button"
                  onClick={onClose}
                  className="p-2.5 rounded-xl hover:bg-slate-100 text-slate-400 hover:text-slate-600 transition-colors cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Date Preset Filter Bar */}
            <div className="flex items-center justify-between mt-6 pt-4 border-t border-slate-200/60">
              <div className="flex items-center gap-2 overflow-x-auto pb-1 sm:pb-0">
                <span className="text-xs font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1 mr-1">
                  <Filter className="w-3 h-3" /> Filter Period:
                </span>
                {[
                  { id: 'all', label: 'All Time' },
                  { id: 'this_month', label: 'This Month' },
                  { id: 'last_month', label: 'Last Month' },
                  { id: 'this_year', label: 'This Year' },
                ].map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setDateFilter(p.id as any)}
                    className={`px-3 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                      dateFilter === p.id
                        ? 'bg-slate-900 text-white shadow-sm'
                        : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200/70'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>

              {statement?.summary?.lastTransactionDate && (
                <div className="hidden sm:block text-xs text-slate-400 font-medium">
                  Last activity: {formatDate(statement.summary.lastTransactionDate)}
                </div>
              )}
            </div>
          </div>

          {/* Sub-Accounts / Consolidated Mode Banner */}
          {(hasSubAccounts || isConsolidated) && (
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 px-6 py-2.5 bg-slate-100 border-b border-slate-200 text-xs text-slate-800">
              <div className="flex items-center gap-2">
                <span className="font-bold inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-white border border-slate-200 text-slate-800">
                  <Building2 className="w-3.5 h-3.5 text-slate-700" />
                  {isConsolidated ? 'Consolidated Agency View' : 'Exact Account View'}
                </span>
                <span className="text-slate-600">
                  {isConsolidated
                    ? `Combining all ${statement?.subAccounts?.length || 0} accounts & sub-branches under "${activeCustomerName}".`
                    : `Showing only "${activeCustomerName}" (${statement?.subAccountsCount} sub-accounts detected).`}
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0 self-end sm:self-auto">
                <button
                  type="button"
                  onClick={() => setIsConsolidated(false)}
                  className={`px-3 py-1 rounded-lg font-bold transition-all cursor-pointer ${
                    !isConsolidated
                      ? 'bg-slate-900 text-white shadow-xs'
                      : 'bg-white text-slate-700 hover:bg-slate-50 border border-slate-200'
                  }`}
                >
                  This Account Only
                </button>
                <button
                  type="button"
                  onClick={() => setIsConsolidated(true)}
                  className={`px-3 py-1 rounded-lg font-bold transition-all cursor-pointer ${
                    isConsolidated
                      ? 'bg-slate-900 text-white shadow-xs'
                      : 'bg-white text-slate-700 hover:bg-slate-50 border border-slate-200'
                  }`}
                >
                  Consolidated ({statement?.subAccounts?.length || ((statement?.subAccountsCount || 0) + 1)} Accounts)
                </button>
              </div>
            </div>
          )}

          {/* Body Content */}
          <div className="flex-1 overflow-y-auto p-6 sm:p-8 space-y-6">
            {loading ? (
              <div className="py-20 text-center flex flex-col items-center justify-center gap-3 text-slate-400">
                <Loader2 className="w-8 h-8 animate-spin text-slate-700" />
                <p className="text-sm font-semibold text-slate-600">Generating customer financial statement...</p>
              </div>
            ) : statement ? (
              <>
                {/* Metric Summary Cards */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                  <div className="bg-white border border-slate-200/90 p-4 sm:p-5 rounded-2xl shadow-xs">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
                      <FileText className="w-4 h-4 text-slate-500" />
                      <span>Total Invoiced</span>
                    </div>
                    <div className="text-2xl font-black text-slate-900 tracking-tight font-heading">
                      {formatCurrency(statement.summary.totalBilled)}
                    </div>
                    <p className="text-xs text-slate-400 mt-1">{statement.summary.invoicesCount} invoices issued</p>
                  </div>

                  <div className="bg-white border border-slate-200/90 p-4 sm:p-5 rounded-2xl shadow-xs">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-emerald-700 uppercase tracking-wider mb-2">
                      <Receipt className="w-4 h-4 text-emerald-600" />
                      <span>Total Deposited / Paid</span>
                    </div>
                    <div className="text-2xl font-black text-emerald-700 tracking-tight font-heading">
                      {formatCurrency(statement.summary.totalPaid)}
                    </div>
                    <p className="text-xs text-emerald-600 mt-1">
                      {statement.summary.depositsCount ?? depositsList.length} deposit{(statement.summary.depositsCount ?? depositsList.length) === 1 ? '' : 's'} ({statement.summary.paymentsCount} allocations)
                    </p>
                  </div>

                  <div
                    className={`p-4 sm:p-5 rounded-2xl border flex flex-col justify-between ${
                      hasOutstanding
                        ? 'bg-amber-50/60 border-amber-200/80 shadow-2xs'
                        : 'bg-white border-slate-200/90 shadow-xs'
                    }`}
                  >
                    <div>
                      <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider mb-2">
                        <TrendingUp className={`w-4 h-4 ${hasOutstanding ? 'text-amber-700' : 'text-slate-500'}`} />
                        <span className={hasOutstanding ? 'text-amber-700' : 'text-slate-500'}>Net Balance Due</span>
                      </div>
                      <div
                        className={`text-2xl font-black tracking-tight font-heading ${
                          hasOutstanding ? 'text-amber-700' : 'text-slate-900'
                        }`}
                      >
                        {formatCurrency(statement.summary.balance)}
                      </div>
                      <p className="text-xs text-slate-500 mt-1">
                        {hasOutstanding ? 'Payment pending' : 'Zero outstanding balance'}
                      </p>
                    </div>

                    {hasOutstanding && !isConsolidated && (
                      <button
                        type="button"
                        onClick={() => setIsSettleModalOpen(true)}
                        className="mt-3.5 w-full py-2 px-3 rounded-xl font-bold text-xs bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer"
                        title="Record a client deposit and allocate across unsettled invoices"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Record Deposit / Pay Balance
                      </button>
                    )}
                  </div>

                  <div className="bg-white border border-slate-200/90 p-4 sm:p-5 rounded-2xl shadow-xs">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
                      <Package className="w-4 h-4 text-slate-500" />
                      <span>Total Orders</span>
                    </div>
                    <div className="text-2xl font-black text-slate-900 tracking-tight font-heading">
                      {statement.summary.jobsCount}
                    </div>
                    <p className="text-xs text-slate-400 mt-1">Production jobs recorded</p>
                  </div>
                </div>

                {Boolean(statement.summary.flaggedInvoicesCount && statement.summary.flaggedInvoicesCount > 0) && (
                  <div className="flex items-center gap-2.5 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
                    <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
                    <p>
                      <strong>Disputed Records Isolated:</strong> {statement.summary.flaggedInvoicesCount} flagged invoice{statement.summary.flaggedInvoicesCount === 1 ? '' : 's'} totaling <strong>{formatCurrency(statement.summary.flaggedInvoicesTotal || 0)}</strong> {statement.summary.flaggedInvoicesCount === 1 ? 'is' : 'are'} excluded from this client&apos;s total bill and ledger.
                    </p>
                  </div>
                )}

                {Boolean(statement.summary.overpaymentCredit && statement.summary.overpaymentCredit > 0.05) && (
                  <div className="flex items-center gap-2.5 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
                    <AlertCircle className="w-4 h-4 shrink-0 text-amber-600" />
                    <p>
                      <strong>Overpayment / Duplicate Payment Detected:</strong> {statement.summary.overpaidInvoicesCount} invoice{statement.summary.overpaidInvoicesCount === 1 ? '' : 's'} ha{statement.summary.overpaidInvoicesCount === 1 ? 's' : 've'} excess payments totaling <strong>{formatCurrency(statement.summary.overpaymentCredit || 0)}</strong>. Review in <em>Deposits &amp; Payments</em> or reverse duplicate entries.
                    </p>
                  </div>
                )}

                {/* Tab Navigation */}
                <div className="p-1.5 rounded-2xl neu-track flex space-x-1 overflow-x-auto hide-scrollbar">
                  {tabs.map((tab) => {
                    const Icon = tab.icon
                    const isActive = activeTab === tab.id
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setActiveTab(tab.id)}
                        className={`py-2 px-4 rounded-xl font-bold text-xs sm:text-sm flex items-center gap-2 transition-all cursor-pointer whitespace-nowrap shrink-0 ${
                          isActive
                            ? 'bg-white text-slate-900 shadow-xs border border-white/80'
                            : 'text-slate-600 hover:text-slate-900 hover:bg-white/40'
                        }`}
                      >
                        <Icon className={`w-4 h-4 ${isActive ? 'text-sky-700' : 'text-slate-400'}`} />
                        <span>{tab.label}</span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-xs font-bold ${
                            isActive ? 'bg-slate-100 text-slate-800' : 'bg-slate-200/60 text-slate-600'
                          }`}
                        >
                          {tab.count}
                        </span>
                      </button>
                    )
                  })}
                </div>

                {/* Tab 0: Sub-Accounts Breakdown (for COLLAGE & other parent accounts) */}
                {activeTab === 'subaccounts' && hasSubAccounts && (
                  <div className="space-y-4">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-500">
                      <p>
                        All sub-accounts &amp; branches under <strong>{activeCustomerName}</strong>. Click any sub-account to view its full ledger, deposits, and settle balances.
                      </p>
                      <span className="font-bold text-slate-800">
                        {statement.subAccounts!.filter(s => s.balance > 0.05).length} owing · {statement.subAccounts!.length} total
                      </span>
                    </div>

                    <div className="border border-slate-200 rounded-2xl overflow-hidden shadow-2xs">
                      <div className="table-container">
                        <table className="table-standard w-full text-sm">
                          <thead>
                            <tr className="bg-slate-50/80">
                              <th className="pl-6">Sub-Account / Branch</th>
                              <th className="text-center">Orders</th>
                              <th className="text-right">Total Billed</th>
                              <th className="text-right">Total Paid</th>
                              <th className="text-right">Balance Due</th>
                              <th className="text-right pr-6">Action</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {statement.subAccounts!.map((sub) => (
                              <tr key={sub.name} className="hover:bg-slate-50/70 transition-colors">
                                <td className="pl-6">
                                  <button
                                    type="button"
                                    onClick={() => handleDrillIntoSubAccount(sub.name, sub.phone)}
                                    className="text-left group cursor-pointer"
                                  >
                                    <div className="font-bold text-slate-900 group-hover:text-sky-700 flex items-center gap-2">
                                      <span>{sub.name}</span>
                                      {!sub.branchLabel && (
                                        <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] font-bold">
                                          Main
                                        </span>
                                      )}
                                    </div>
                                    <div className="text-[11px] text-slate-400">
                                      {sub.invoicesCount} invoice{sub.invoicesCount === 1 ? '' : 's'}
                                      {sub.unpaidInvoicesCount > 0 && ` · ${sub.unpaidInvoicesCount} unpaid`}
                                    </div>
                                  </button>
                                </td>
                                <td className="text-center font-semibold text-slate-700">{sub.jobsCount}</td>
                                <td className="text-right font-semibold text-slate-900">{formatCurrency(sub.totalBilled)}</td>
                                <td className="text-right font-semibold text-emerald-700">{formatCurrency(sub.totalPaid)}</td>
                                <td className="text-right">
                                  {sub.balance > 0.05 ? (
                                    <span className="font-black text-amber-700">{formatCurrency(sub.balance)}</span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                      Settled
                                    </span>
                                  )}
                                </td>
                                <td className="text-right pr-6">
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    onClick={() => handleDrillIntoSubAccount(sub.name, sub.phone)}
                                    className="text-xs font-bold cursor-pointer"
                                  >
                                    Open Account
                                  </Button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>
                )}

                {/* Tab 1: Statement Ledger (Deposits shown clearly BEFORE deductions) */}
                {activeTab === 'ledger' && (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between text-xs text-slate-500">
                      <p>
                        Chronological statement showing exact client <strong>Deposits Received</strong> and how each deposit was deducted across invoices.
                      </p>
                      <span className="font-semibold text-slate-700">Showing {statement.ledger.length} entries</span>
                    </div>

                    <div className="border border-slate-200 rounded-2xl overflow-hidden shadow-2xs">
                      <div className="table-container">
                        <table className="table-standard w-full text-sm">
                          <thead>
                            <tr className="bg-slate-50/80">
                              <th className="pl-6">Date</th>
                              <th>Type</th>
                              <th>Reference</th>
                              <th>Description &amp; Deductions</th>
                              <th className="text-right">Billed (+)</th>
                              <th className="text-right">Deposit Paid (-)</th>
                              <th className={userRole === 'admin' ? 'text-right' : 'text-right pr-6'}>Balance</th>
                              {userRole === 'admin' && <th className="text-right pr-6">Action</th>}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {statement.ledger.map((row) => {
                              const isInvoice = row.type === 'invoice'
                              const singlePaymentId =
                                !isInvoice && row.allocations && row.allocations.length === 1
                                  ? row.allocations[0].paymentId
                                  : row.id.replace('pay-', '')
                              const matchedPayment = statement.payments.find(p => p.id === singlePaymentId) || {
                                id: singlePaymentId,
                                amount: row.credit,
                                method: row.paymentMethod || 'cash',
                                reference: row.reference,
                                notes: row.description,
                              }

                              return (
                                <tr
                                  key={row.id}
                                  className={`hover:bg-slate-50/60 transition-colors ${!isInvoice ? 'bg-emerald-50/20' : ''}`}
                                >
                                  <td className="pl-6 text-slate-600 font-medium whitespace-nowrap align-top">
                                    {formatDateTime(row.date)}
                                  </td>
                                  <td className="align-top">
                                    {isInvoice ? (
                                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-bold bg-blue-50 text-blue-700 border border-blue-100">
                                        <ArrowUpRight className="w-3.5 h-3.5 text-blue-500" />
                                        Invoice
                                      </span>
                                    ) : (
                                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                                        <ArrowDownRight className="w-3.5 h-3.5 text-emerald-600" />
                                        Deposit
                                      </span>
                                    )}
                                  </td>
                                  <td className="font-bold text-slate-900 align-top whitespace-nowrap">{row.reference}</td>
                                  <td className="text-slate-700 text-xs align-top">
                                    <div className="font-semibold text-slate-800">{row.description}</div>
                                    {!isInvoice && typeof row.balanceBefore === 'number' && (
                                      <div className="text-[11px] text-slate-500 mt-0.5 font-mono">
                                        Balance before deposit: <strong>{formatCurrency(row.balanceBefore)}</strong> → After:{' '}
                                        <strong>{formatCurrency(row.runningBalance)}</strong>
                                      </div>
                                    )}
                                    {!isInvoice && row.allocations && row.allocations.length > 0 && (
                                      <div className="mt-1.5 flex flex-wrap gap-1">
                                        {row.allocations.map((alloc) => (
                                          <span
                                            key={alloc.paymentId}
                                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white border border-slate-200 text-[11px] font-mono text-slate-700"
                                          >
                                            <span className="font-bold text-sky-700">{alloc.invoiceNumber}</span>
                                            <span className="text-emerald-700 font-bold">-{formatCurrency(alloc.amount)}</span>
                                          </span>
                                        ))}
                                      </div>
                                    )}
                                    {row.recordedBy && (
                                      <div className="text-[11px] text-slate-400 mt-1">Received by: {row.recordedBy}</div>
                                    )}
                                  </td>
                                  <td className="text-right font-bold text-slate-800 align-top whitespace-nowrap">
                                    {row.debit > 0 ? formatCurrency(row.debit) : '-'}
                                  </td>
                                  <td className="text-right font-black text-emerald-700 align-top whitespace-nowrap">
                                    {row.credit > 0 ? formatCurrency(row.credit) : '-'}
                                  </td>
                                  <td
                                    className={`text-right font-black whitespace-nowrap align-top ${
                                      userRole === 'admin' ? '' : 'pr-6'
                                    }`}
                                  >
                                    <span className={row.runningBalance > 0 ? 'text-amber-600' : 'text-slate-700'}>
                                      {formatCurrency(row.runningBalance)}
                                    </span>
                                  </td>
                                  {userRole === 'admin' && (
                                    <td className="text-right pr-6 whitespace-nowrap align-top">
                                      {row.type === 'payment' && (!row.allocations || row.allocations.length <= 1) && (
                                        <AdminPaymentCorrectionModal
                                          payment={matchedPayment as any}
                                          userRole={userRole}
                                          buttonText="Reverse Credit"
                                          variant="danger-badge"
                                          onSuccess={() => {
                                            fetchStatementData()
                                            onCustomerUpdated?.()
                                          }}
                                        />
                                      )}
                                      {row.type === 'payment' && row.allocations && row.allocations.length > 1 && (
                                        <button
                                          type="button"
                                          onClick={() => setActiveTab('payments')}
                                          className="text-[11px] font-bold text-slate-500 hover:text-slate-800 underline cursor-pointer"
                                        >
                                          Manage ({row.allocations.length})
                                        </button>
                                      )}
                                    </td>
                                  )}
                                </tr>
                              )
                            })}
                            {statement.ledger.length === 0 && (
                              <tr>
                                <td colSpan={userRole === 'admin' ? 8 : 7} className="text-center py-12 text-slate-400 font-medium">
                                  No transaction entries for this selected period.
                                </td>
                              </tr>
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>
                )}

                {/* Tab 2: Invoices Breakdown with Per-Invoice Deposit History */}
                {activeTab === 'invoices' && (
                  <div className="space-y-4">
                    <div className="border border-slate-200 rounded-2xl overflow-hidden shadow-2xs">
                      <div className="table-container">
                        <table className="table-standard w-full text-sm">
                          <thead>
                            <tr className="bg-slate-50/80">
                              <th className="pl-6">Invoice No. &amp; Deposits</th>
                              <th>Date Issued</th>
                              <th>Status</th>
                              <th className="text-right">Total Amount</th>
                              <th className="text-right">Deposits Paid</th>
                              <th className="text-right pr-6">Balance Due</th>
                              <th className="text-right pr-4"></th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {statement.invoices.map((inv) => {
                              const invDeposits = Array.isArray(inv.payments) ? inv.payments : []
                              return (
                                <tr key={inv.id} className="hover:bg-slate-50/60 transition-colors">
                                  <td className="pl-6 align-top">
                                    <Link
                                      href={`/print/invoice/${inv.id}`}
                                      target="_blank"
                                      className="font-bold text-sky-700 hover:underline inline-flex items-center gap-1.5"
                                    >
                                      <span>{inv.invoice_number}</span>
                                      <ExternalLink className="w-3 h-3 text-slate-400" />
                                    </Link>
                                    {invDeposits.length > 0 && (
                                      <div className="mt-1.5 space-y-1">
                                        {invDeposits.map((dep: any) => (
                                          <div
                                            key={dep.id}
                                            className="text-[11px] bg-emerald-50/70 border border-emerald-200/70 rounded-lg px-2 py-1 text-slate-700 flex flex-wrap items-center gap-x-2 gap-y-0.5"
                                          >
                                            <span className="font-bold text-emerald-800">Deposit #{dep.depositIndex}:</span>
                                            <span className="font-mono font-bold text-emerald-700">
                                              {formatCurrency(dep.amount)}
                                            </span>
                                            <span className="text-slate-500">
                                              ({formatDate(dep.recorded_at)} · {(dep.method || 'cash').toUpperCase()})
                                            </span>
                                            {dep.parentDepositTotal && dep.parentDepositTotal > dep.amount + 0.01 && (
                                              <span className="text-sky-700 font-semibold">
                                                from {formatCurrency(dep.parentDepositTotal)} deposit
                                              </span>
                                            )}
                                            <span className="font-mono text-slate-500">
                                              → Bal: <strong className="text-slate-800">{formatCurrency(dep.balanceAfter)}</strong>
                                            </span>
                                          </div>
                                        ))}
                                      </div>
                                    )}
                                  </td>
                                  <td className="text-slate-600 font-medium whitespace-nowrap align-top">
                                    {formatDate(inv.issued_at)}
                                  </td>
                                  <td className="align-top">
                                    <span
                                      className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold uppercase ${
                                        inv.status === 'paid'
                                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                          : inv.status === 'partial'
                                          ? 'bg-amber-50 text-amber-700 border border-amber-200'
                                          : 'bg-rose-50 text-rose-700 border border-rose-200'
                                      }`}
                                    >
                                      {inv.status}
                                    </span>
                                  </td>
                                  <td className="text-right font-bold text-slate-900 align-top">
                                    {formatCurrency(inv.total)}
                                  </td>
                                  <td className="text-right font-bold text-emerald-600 align-top">
                                    {formatCurrency(inv.amount_paid)}
                                  </td>
                                  <td className="text-right pr-6 font-black text-amber-600 align-top">
                                    {formatCurrency(inv.balance_due)}
                                  </td>
                                  <td className="text-right pr-4 align-top">
                                    <div className="flex items-center justify-end gap-1.5">
                                      {inv.balance_due > 0.009 && (
                                        <RecordPaymentModal
                                          invoice={inv}
                                          balance={inv.balance_due}
                                          customerName={activeCustomerName}
                                          payUrl={
                                            inv.group_id
                                              ? `/dashboard/jobs/group/${inv.group_id}`
                                              : inv.job_id
                                              ? `/dashboard/jobs/${inv.job_id}`
                                              : `/dashboard/jobs`
                                          }
                                        />
                                      )}
                                      <EditInvoiceModal invoice={inv} userRole={userRole} />
                                    </div>
                                  </td>
                                </tr>
                              )
                            })}
                            {statement.invoices.length === 0 && (
                              <tr>
                                <td colSpan={7} className="text-center py-12 text-slate-400 font-medium">
                                  No invoices found.
                                </td>
                              </tr>
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>
                )}

                {/* Tab 3: Deposits & Payments Received (Grouped by Client Deposit BEFORE Deductions) */}
                {activeTab === 'payments' && (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between text-xs text-slate-500">
                      <p>
                        Every payment shows the <strong>exact Deposit paid by the client</strong> first, followed by the exact invoice deductions applied from that deposit.
                      </p>
                      <span className="font-semibold text-slate-700">
                        {depositsList.length} deposit{depositsList.length === 1 ? '' : 's'} recorded
                      </span>
                    </div>

                    {depositsList.length === 0 ? (
                      <div className="border border-slate-200 rounded-2xl p-12 text-center text-slate-400 text-sm font-medium">
                        No deposits or payments recorded.
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {depositsList.map((dep, idx) => {
                          const depositNumber = depositsList.length - idx
                          return (
                            <div
                              key={dep.id}
                              className="border border-slate-200 rounded-2xl overflow-hidden bg-white shadow-2xs"
                            >
                              {/* Deposit Header Banner */}
                              <div className="px-5 py-3.5 bg-emerald-50/70 border-b border-emerald-200/80 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                <div className="flex items-center gap-3 flex-wrap">
                                  <span className="px-2.5 py-1 rounded-lg bg-emerald-700 text-white text-xs font-black uppercase tracking-wider">
                                    Deposit #{depositNumber}
                                  </span>
                                  <span className="text-base font-black text-emerald-900">
                                    {formatCurrency(dep.totalDeposit)}
                                  </span>
                                  <span className="px-2 py-0.5 rounded-md bg-white border border-emerald-200 text-[11px] font-bold text-slate-700 uppercase">
                                    {PAYMENT_METHOD_LABELS[dep.method as keyof typeof PAYMENT_METHOD_LABELS] || dep.method}
                                  </span>
                                  {dep.reference && (
                                    <span className="font-mono text-xs font-semibold text-slate-700">
                                      Ref: {dep.reference}
                                    </span>
                                  )}
                                </div>
                                <div className="text-xs text-slate-600 sm:text-right">
                                  <div className="font-semibold">{formatDateTime(dep.date)}</div>
                                  <div className="text-[11px] text-slate-500">
                                    Received by: <strong>{dep.recordedBy}</strong>
                                    {typeof dep.balanceBefore === 'number' && typeof dep.balanceAfter === 'number' && (
                                      <span className="ml-2 font-mono">
                                        · Bal: {formatCurrency(dep.balanceBefore)} →{' '}
                                        <strong>{formatCurrency(dep.balanceAfter)}</strong>
                                      </span>
                                    )}
                                  </div>
                                </div>
                              </div>

                              {/* Deductions / Allocations Table */}
                              <div className="px-5 py-3">
                                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-2">
                                  Deductions Applied from this Deposit ({dep.allocations.length} invoice{dep.allocations.length === 1 ? '' : 's'})
                                </p>
                                <div className="divide-y divide-slate-100">
                                  {dep.allocations.map((alloc) => (
                                    <div
                                      key={alloc.paymentId}
                                      className="py-2 flex items-center justify-between gap-3 text-xs"
                                    >
                                      <div className="flex items-center gap-2 flex-wrap">
                                        {alloc.invoiceId ? (
                                          <Link
                                            href={`/print/invoice/${alloc.invoiceId}`}
                                            target="_blank"
                                            className="font-bold text-sky-700 hover:underline inline-flex items-center gap-1"
                                          >
                                            <span>{alloc.invoiceNumber}</span>
                                            <ExternalLink className="w-3 h-3 text-slate-400" />
                                          </Link>
                                        ) : (
                                          <span className="font-bold text-slate-800">{alloc.invoiceNumber}</span>
                                        )}
                                        {alloc.notes && (
                                          <span className="text-slate-500">· {alloc.notes}</span>
                                        )}
                                      </div>

                                      <div className="flex items-center gap-3 shrink-0">
                                        <span className="font-mono font-bold text-emerald-700">
                                          -{formatCurrency(alloc.amount)}
                                        </span>
                                        {userRole === 'admin' && alloc.rawPayment && (
                                          <AdminPaymentCorrectionModal
                                            payment={alloc.rawPayment}
                                            userRole={userRole}
                                            buttonText="Reverse Credit"
                                            variant="danger-badge"
                                            onSuccess={() => {
                                              fetchStatementData()
                                              onCustomerUpdated?.()
                                            }}
                                          />
                                        )}
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )}

                {/* Tab 4: Job Orders */}
                {activeTab === 'jobs' && (
                  <div className="space-y-4">
                    <div className="border border-slate-200 rounded-2xl overflow-hidden shadow-2xs">
                      <div className="table-container">
                        <table className="table-standard w-full text-sm">
                          <thead>
                            <tr className="bg-slate-50/80">
                              <th className="pl-6">Job No.</th>
                              <th>Date</th>
                              <th>Product</th>
                              <th>Dimensions</th>
                              <th>Qty</th>
                              <th>Status</th>
                              <th className="text-right pr-6">Line Total</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {statement.jobs.map((j) => (
                              <tr key={j.id} className="hover:bg-slate-50/60 transition-colors">
                                <td className="pl-6 font-bold text-sky-700">
                                  <Link href={`/dashboard/jobs/${j.id}`} className="hover:underline flex items-center gap-1.5">
                                    <span>{j.job_number}</span>
                                    <ExternalLink className="w-3 h-3 text-slate-400" />
                                  </Link>
                                </td>
                                <td className="text-slate-600 font-medium whitespace-nowrap">{formatDate(j.created_at)}</td>
                                <td className="font-semibold text-slate-800">{j.product_types?.name || 'Standard Print'}</td>
                                <td className="text-slate-500 font-mono text-xs">
                                  {j.width} × {j.height} {j.dimension_unit}
                                </td>
                                <td className="font-semibold text-slate-700">{j.quantity}</td>
                                <td>
                                  <StatusBadge status={j.status} />
                                </td>
                                <td className="text-right pr-6 font-black text-slate-900">{formatCurrency(j.line_total)}</td>
                              </tr>
                            ))}
                            {statement.jobs.length === 0 && (
                              <tr>
                                <td colSpan={7} className="text-center py-12 text-slate-400 font-medium">
                                  No jobs recorded.
                                </td>
                              </tr>
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="p-12 text-center text-slate-400">
                Customer statement details could not be loaded.
              </div>
            )}
          </div>

          {/* Modal Footer */}
          <div className="p-4 sm:p-6 bg-slate-50/80 border-t border-slate-200/80 flex flex-col sm:flex-row items-center justify-between gap-4">
            <div className="text-xs text-slate-500 text-center sm:text-left">
              {statement?.summary.firstTransactionDate && (
                <span>
                  Client since <strong>{formatDate(statement.summary.firstTransactionDate)}</strong>
                </span>
              )}
            </div>
            <div className="flex items-center gap-3">
              <Button variant="outline" onClick={onClose} className="cursor-pointer">
                Close
              </Button>
              <Link href={printUrl} target="_blank">
                <Button variant="primary" className="cursor-pointer shadow-md">
                  <Printer className="w-4 h-4 mr-2" />
                  Print Official Statement
                </Button>
              </Link>
            </div>
          </div>
        </motion.div>

        {/* Settle Customer Balance Modal */}
        {statement && (
          <SettleCustomerBalanceModal
            isOpen={isSettleModalOpen}
            onClose={() => setIsSettleModalOpen(false)}
            onSuccess={() => {
              fetchStatementData()
              onCustomerUpdated?.()
            }}
            customerName={activeCustomerName}
            customerPhone={activeCustomerPhone}
            totalOutstanding={statement.summary.balance}
            invoices={statement.invoices}
          />
        )}
      </div>
    </AnimatePresence>
  )
}
