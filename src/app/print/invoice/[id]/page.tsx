import type { Metadata } from 'next'
import { createClient } from '@/lib/supabase/server'
import { notFound } from 'next/navigation'
import { AutoPrint, PrintButton } from '@/components/print/AutoPrint'
import { formatDate, PAYMENT_METHOD_LABELS } from '@/lib/utils'
import { parseDepositMetadata } from '@/lib/payment-deposits'
import QRCode from 'react-qr-code'

export async function generateMetadata(props: {
  params: Promise<{ id: string }>
}): Promise<Metadata> {
  const params = await props.params
  const supabase = await createClient()

  const { data: invoiceRaw } = await supabase
    .from('invoices')
    .select(`
      invoice_number,
      job_groups(customer_name),
      jobs(customer_name)
    `)
    .eq('id', params.id)
    .single()

  const invoice = invoiceRaw as any
  if (!invoice) return { title: 'Invoice' }

  const customerName =
    invoice.job_groups?.customer_name ||
    invoice.jobs?.customer_name ||
    'Customer'

  return {
    title: `INVOICE NO. ${invoice.invoice_number} - ${customerName.toUpperCase()}`,
  }
}

export default async function InvoicePrintPage(props: {
  params: Promise<{ id: string }>
}) {
  const params = await props.params
  const supabase = await createClient()

  const { data } = await supabase
    .from('invoices')
    .select(`
      *,
      tenants(name),
      payments(
        id,
        amount,
        method,
        reference,
        notes,
        recorded_at,
        profiles(full_name)
      ),
      job_groups(
        customer_name,
        customer_phone,
        jobs(
          *,
          product_types(name)
        )
      ),
      jobs(
        *,
        product_types(name)
      )
    `)
    .eq('id', params.id)
    .single()

  const invoice = data as any
  if (!invoice) notFound()

  let customerName = ''
  let customerPhone = ''
  let jobsList: any[] = []

  if (invoice.group_id && invoice.job_groups) {
    customerName = invoice.job_groups.customer_name
    customerPhone = invoice.job_groups.customer_phone || ''
    jobsList = invoice.job_groups.jobs || []
  } else if (invoice.jobs) {
    customerName = invoice.jobs.customer_name
    customerPhone = invoice.jobs.customer_phone || ''
    jobsList = [invoice.jobs]
  } else {
    notFound()
  }

  // Sort jobs by created_at ascending
  jobsList.sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime())

  // Sort deposits/payments chronologically (oldest first) so each deposit & running balance is traceable
  const sortedPayments = [...(invoice.payments || [])].sort(
    (a: any, b: any) => new Date(a.recorded_at || 0).getTime() - new Date(b.recorded_at || 0).getTime()
  )
  let runningInvBalance = Number(invoice.total || 0)
  const depositTrail = sortedPayments.map((p: any, idx: number) => {
    const amt = Math.round(Number(p.amount || 0) * 100) / 100
    runningInvBalance = Math.max(0, Math.round((runningInvBalance - amt) * 100) / 100)
    const meta = parseDepositMetadata(p.notes)
    return {
      id: p.id || `dep-${idx}`,
      index: idx + 1,
      amount: amt,
      method: p.method || 'cash',
      reference: p.reference || null,
      recordedAt: p.recorded_at,
      recordedBy: p.profiles?.full_name || 'Accounts Staff',
      parentDepositTotal: meta.totalDeposit,
      cleanNotes: meta.cleanNotes,
      balanceAfter: runningInvBalance,
    }
  })

  const totalPaid = depositTrail.reduce((sum: number, p) => sum + p.amount, 0)
  const balance = Math.max(0, Math.round((Number(invoice.total || 0) - totalPaid) * 100) / 100)

  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3000'
  const qrData = `${siteUrl}/track/invoice/${invoice.id}`

  // PDF filename format matches printed header: "INVOICE NO. INV-261007-001 - CUSTOMER NAME"
  const docTitle = `INVOICE NO. ${invoice.invoice_number} - ${customerName.toUpperCase()}`

  return (
    <div className="invoice-sheet max-w-4xl mx-auto p-8 font-sans text-black bg-white min-h-[900px] print:min-h-0 print:h-auto flex flex-col">
      <AutoPrint title={docTitle} />

      {invoice.is_flagged && (
        <div className="mb-4 rounded-xl border-2 border-dashed border-rose-500 bg-rose-50 p-3 text-center text-xs font-bold uppercase tracking-wider text-rose-700 print:border-rose-400">
          ⚠️ Flagged Invoice for Review - Reason: {invoice.flag_reason || 'Incorrect entry'}
        </div>
      )}

      {/* Set the page title for PDF filename & suppress browser header/footer */}
      <title>{docTitle}</title>
      <style dangerouslySetInnerHTML={{ __html: `
        @page {
          margin: 0 !important;
          size: A4 portrait;
        }
        @media print {
          @page {
            margin: 0 !important;
            size: A4 portrait;
          }
          html, body {
            margin: 0 !important;
            padding: 0 !important;
            width: 100% !important;
            color: #000000 !important;
            background: #ffffff !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          .invoice-sheet {
            padding: 10mm 14mm !important;
            margin: 0 auto !important;
            width: 100% !important;
            max-width: 100% !important;
            box-sizing: border-box !important;
          }
          .no-print {
            display: none !important;
          }
          * {
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
        }
      `}} />

      {/* Header with Shop Logo and QR Code */}
      <div className="flex justify-between items-center mb-6 pb-2">
        <img src="/Print_DPI_Logo.png" alt="Print DPI DIGITAL PRESS" className="h-20 object-contain" />
        <div className="flex flex-col items-end">
          <QRCode value={qrData} size={84} level="M" />
          <span className="text-[10px] font-bold text-black uppercase mt-1 tracking-wider">Scan to Track</span>
        </div>
      </div>

      <div className="text-base font-extrabold text-black border-b-2 border-black pb-1 mb-1 tracking-wide">
        INVOICE NO. {invoice.invoice_number}
      </div>
      
      <div className="flex justify-between items-center border-b-2 border-black pb-1 mb-1">
        <div className="text-sm font-bold text-black">{formatDate(invoice.issued_at)}</div>
        <div className="text-black font-extrabold text-base uppercase">GHS {Number(invoice.total).toFixed(2)}</div>
      </div>
      
      <div className="text-sm font-extrabold text-black border-b-2 border-black pb-1 mb-1">
        PAYMENT DUE BY &nbsp; {formatDate(invoice.issued_at)}
      </div>
      
      <div className="text-sm border-b-2 border-black pb-1 mb-6">
        <span className="font-extrabold text-base text-black inline-block uppercase">
          {customerName}
        </span>
        {customerPhone && (
          <span className="text-sm font-bold text-black ml-3">({customerPhone})</span>
        )}
        <div className="font-bold text-xs text-black mt-0.5">Accra, Ghana</div>
      </div>

      <table className="w-full mb-8 text-left border-collapse text-sm">
        <thead>
          <tr className="border-y-2 border-black bg-slate-100">
            <th className="py-2 px-3 font-extrabold text-black uppercase w-24">QUANTITY</th>
            <th className="py-2 px-3 font-extrabold text-black uppercase">DETAILS</th>
            <th className="py-2 px-3 font-extrabold text-black uppercase text-center w-32">UNIT PRICE</th>
            <th className="py-2 px-3 font-extrabold text-black uppercase text-center w-32">LINE TOTAL</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-black/40 border-b-2 border-black font-bold text-black">
          {jobsList.map((job: any, index: number) => (
            <tr key={job.id} className={index % 2 === 0 ? "bg-slate-50" : "bg-white"}>
              <td className="py-2 px-3 font-black text-black text-center">{job.quantity}</td>
              <td className="py-2 px-3 uppercase text-black font-bold">
                {job.product_types?.name} {job.width} × {job.height} {job.dimension_unit}
                {job.notes && <div className="text-xs text-black normal-case font-semibold">{job.notes}</div>}
              </td>
              <td className="py-2 px-3 text-center text-black font-bold">{(job.line_total / job.quantity).toFixed(2)}</td>
              <td className="py-2 px-3 text-center font-black text-black">{Number(job.line_total).toFixed(2)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="mb-6">
        <div className="bg-slate-100 font-black text-black px-3 py-1 text-xs uppercase mb-1 border-l-4 border-black">
          NOTE
        </div>
        <div className="px-3 text-sm font-black text-black uppercase tracking-wide">
          UPFRONT PAYMENT
        </div>
      </div>

      {/* Deposits & Installment Payment History shown BEFORE final deductions for accountability */}
      {depositTrail.length > 0 && (
        <div className="mb-6">
          <div className="bg-slate-100 font-black text-black px-3 py-1 text-xs uppercase mb-2 border-l-4 border-black flex justify-between items-center">
            <span>DEPOSITS &amp; PAYMENTS RECORDED ({depositTrail.length})</span>
            <span>TOTAL DEPOSITED: GHS {totalPaid.toFixed(2)}</span>
          </div>
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-y border-black bg-slate-50">
                <th className="py-1.5 px-2 font-extrabold uppercase">Deposit</th>
                <th className="py-1.5 px-2 font-extrabold uppercase">Date</th>
                <th className="py-1.5 px-2 font-extrabold uppercase">Method &amp; Ref</th>
                <th className="py-1.5 px-2 font-extrabold uppercase">Received By</th>
                <th className="py-1.5 px-2 font-extrabold uppercase text-right">Deposit Applied</th>
                <th className="py-1.5 px-2 font-extrabold uppercase text-right">Balance After</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-black/25 border-b border-black font-semibold">
              {depositTrail.map((dep) => {
                const methodLabel =
                  PAYMENT_METHOD_LABELS[dep.method as keyof typeof PAYMENT_METHOD_LABELS] ||
                  dep.method.toUpperCase()
                return (
                  <tr key={dep.id}>
                    <td className="py-1.5 px-2 font-black whitespace-nowrap">
                      Deposit #{dep.index}
                    </td>
                    <td className="py-1.5 px-2 whitespace-nowrap">
                      {dep.recordedAt ? formatDate(dep.recordedAt) : '-'}
                    </td>
                    <td className="py-1.5 px-2">
                      <span className="font-bold uppercase">{methodLabel}</span>
                      {dep.reference && <span className="ml-1 font-mono">({dep.reference})</span>}
                      {dep.parentDepositTotal && dep.parentDepositTotal > dep.amount + 0.01 && (
                        <div className="text-[10px] font-bold">
                          From Client Deposit of GHS {dep.parentDepositTotal.toFixed(2)}
                        </div>
                      )}
                    </td>
                    <td className="py-1.5 px-2">{dep.recordedBy}</td>
                    <td className="py-1.5 px-2 text-right font-black whitespace-nowrap">
                      GHS {dep.amount.toFixed(2)}
                    </td>
                    <td className="py-1.5 px-2 text-right font-bold whitespace-nowrap">
                      GHS {dep.balanceAfter.toFixed(2)}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex flex-col items-end mb-6 text-sm">
        <div className="w-80 space-y-1.5 text-right font-bold text-black">
          {Number(invoice.discount_amount || 0) > 0 && (
            <div className="flex justify-between">
              <span className="text-black font-bold">Subtotal</span>
              <span className="text-black font-bold">GHS {Number(invoice.subtotal ?? (Number(invoice.total) + Number(invoice.discount_amount))).toFixed(2)}</span>
            </div>
          )}
          <div className="flex justify-between">
            <span className="text-black font-bold">Discount</span>
            <span className="text-black font-bold">- GHS {Number(invoice.discount_amount || 0).toFixed(2)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-black font-bold">Net Total</span>
            <span className="text-black font-black">GHS {Number(invoice.total).toFixed(2)}</span>
          </div>
          <div className="flex justify-between border-b-2 border-black pb-1.5">
            <span className="text-black font-bold">Add VAT</span>
            <span className="text-black font-bold">0.00</span>
          </div>
          <div className="flex justify-between font-black text-black pt-1">
            <span>
              {depositTrail.length > 0
                ? `Less Deposits / Payments (${depositTrail.length})`
                : 'Deposits / Amount Paid'}
            </span>
            <span>- GHS {Number(totalPaid).toFixed(2)}</span>
          </div>
        </div>
        
        <div className="w-[450px] flex justify-between border-y-2 border-black mt-3 font-black text-black bg-slate-50 text-base">
          <div className="py-2 uppercase text-right flex-1 border-r-2 border-black pr-3 tracking-wider">BALANCE DUE</div>
          <div className="py-2 pl-3 w-36 text-center text-lg font-black text-black">GHS {Number(balance).toFixed(2)}</div>
        </div>
      </div>

      {/* Spacer to push footer to the bottom */}
      <div className="flex-1"></div>

      {/* Footer: Payment details */}
      <div className="text-xs mt-6 border-t-2 border-black pt-3">
        <h3 className="font-extrabold text-black text-sm uppercase mb-2 tracking-wider">PAYMENT DETAILS</h3>
        <table className="w-96 text-black font-bold">
          <tbody>
            <tr>
              <td className="py-0.5 text-black font-bold w-44">Name of Beneficiary:</td>
              <td className="py-0.5 uppercase font-extrabold text-black">PRINT DPI</td>
            </tr>
            <tr>
              <td className="py-0.5 text-black font-bold">Mobile Money No.</td>
              <td className="py-0.5 uppercase font-extrabold text-black">0598608209</td>
            </tr>
            <tr>
              <td className="py-0.5 text-black font-bold">Name of Bank:</td>
              <td className="py-0.5 uppercase font-extrabold text-black">FIDELITY BANK</td>
            </tr>
            <tr>
              <td className="py-0.5 text-black font-bold">Address of Bank:</td>
              <td className="py-0.5 uppercase font-extrabold text-black">KANESHIE</td>
            </tr>
            <tr>
              <td className="py-0.5 text-black font-bold">Account Number:</td>
              <td className="py-0.5 uppercase font-extrabold text-black">2400446763917</td>
            </tr>
            <tr>
              <td className="py-0.5 text-black font-bold">SWIFT Code:</td>
              <td className="py-0.5 uppercase font-extrabold text-black">FBLIGHAC</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div className="no-print mt-6 text-center text-sm text-gray-500">
        <PrintButton />
      </div>
    </div>
  )
}
