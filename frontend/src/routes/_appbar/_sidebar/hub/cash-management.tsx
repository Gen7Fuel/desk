import { createFileRoute, redirect } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { CalendarIcon } from 'lucide-react'
import { format, getDay, parseISO, subDays, subMonths } from 'date-fns'
import { can, getTokenPayload } from '@/lib/permissions'
import { apiFetch } from '@/lib/api'
import { SitePicker } from '@/components/custom/SitePicker'
import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import { SITE_BANK_ACCOUNTS } from '@/lib/sage-bank-accounts'
import { buildReceiptLines, tillOverShortFor } from '@/lib/sage-other-receipt-lines'

export const Route = createFileRoute('/_appbar/_sidebar/hub/cash-management')({
  component: RouteComponent,
  beforeLoad: () => {
    if (typeof window !== 'undefined' && !can('hub.cashManagement', 'read')) {
      throw redirect({ to: '/' })
    }
  },
})

const HUB = 'https://app.gen7fuel.com'

function todayIso(): string {
  return new Date().toISOString().split('T')[0]
}

function getExternalToken(): string {
  const payload = getTokenPayload() as { externalToken?: string } | null
  return payload?.externalToken ?? ''
}

interface BankEntry {
  amount: number
}

interface CashRecResponse {
  kardpoll: { sales: number; ar: number } | null
  bank: {
    miscCredits?: Array<BankEntry>
    gblCredits?: Array<BankEntry>
    merchantFees?: number
    gblCreditsFiltered?: number
    ontarioIntegratedTax?: number
    transferFrom?: number
    nightDeposit?: number
  } | null
  cashSummary: {
    totals: {
      totalPos?: number
      afdGiftCard?: number
      kioskGiftCard?: number
      totalSales?: number
      item_sales?: number
      report_canadian_cash?: number
      missedCpl?: number
      canadian_cash_collected?: number
      couponsAccepted?: number
      giftCertificates?: number
      cashOffCoupons?: number
      gasolineCoupons?: number
      otherCoupons?: number
      gst?: number
      pst?: number
      onlineLottoTotal?: number
      instantLottTotal?: number
      lottoPayout?: number
    }
    handheldDebit?: number
    unsettledPrepays?: number
  } | null
  adjustedOverShort?: number | null
  bankRec?: number
}

interface ArRow {
  customerName?: string
  customer?: string
  amount?: number
}

interface DepositLine {
  key: string
  id: string
  source?: 'other-receipt' | 'ar-payment'
  payer?: string | null
  description?: string | null
  amount?: string
  date?: string
}

// ── Formatting ────────────────────────────────────────────────────────────────

function fmtVal(v: number): string {
  const abs = Math.abs(v).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
  return v < 0 ? `(${abs})` : abs
}

// ── Aggregation helpers ───────────────────────────────────────────────────────

async function resolveAggregateDates(
  site: string,
  selectedDate: string,
): Promise<Array<string>> {
  const windowStart = format(subDays(parseISO(selectedDate), 14), 'yyyy-MM-dd')
  const tagsRes = await fetch(
    `${HUB}/api/cash-rec/tags?site=${encodeURIComponent(site)}&startDate=${windowStart}&endDate=${selectedDate}`,
    { headers: { Authorization: `Bearer ${getExternalToken()}` } },
  )
  const taggedDates = new Set<string>(
    tagsRes.ok
      ? ((await tagsRes.json()) as Array<{ date: string }>).map((t) => t.date)
      : [],
  )

  const isHW = (d: Date) => {
    const dow = getDay(d)
    return (
      dow === 0 ||
      dow === 5 ||
      dow === 6 ||
      taggedDates.has(format(d, 'yyyy-MM-dd'))
    )
  }

  const sel = parseISO(selectedDate)
  // Non-holiday, non-weekend days show only themselves
  if (!isHW(sel)) return [selectedDate]

  // Always include the immediately previous day
  let prev = subDays(sel, 1)
  const dates: Array<string> = [format(prev, 'yyyy-MM-dd'), selectedDate]

  // Walk further back only while the included previous day is also holiday/weekend
  while (isHW(prev)) {
    const next = subDays(prev, 1)
    if (!isHW(next)) break
    prev = next
    dates.unshift(format(prev, 'yyyy-MM-dd'))
  }

  return dates
}

function sumResponses(arr: Array<CashRecResponse>): CashRecResponse {
  const sumNum = (fn: (r: CashRecResponse) => number | undefined) =>
    arr.reduce((s, r) => s + (fn(r) ?? 0), 0)

  return {
    kardpoll: {
      sales: sumNum((r) => r.kardpoll?.sales),
      ar: sumNum((r) => r.kardpoll?.ar),
    },
    bank: {
      miscCredits: arr.flatMap((r) => r.bank?.miscCredits ?? []),
      gblCredits: arr.flatMap((r) => r.bank?.gblCredits ?? []),
      merchantFees: sumNum((r) => r.bank?.merchantFees),
      gblCreditsFiltered: sumNum((r) => r.bank?.gblCreditsFiltered),
      ontarioIntegratedTax: sumNum((r) => r.bank?.ontarioIntegratedTax),
      transferFrom: sumNum((r) => r.bank?.transferFrom),
      nightDeposit: sumNum((r) => r.bank?.nightDeposit),
    },
    cashSummary: {
      totals: {
        totalPos: sumNum((r) => r.cashSummary?.totals.totalPos),
        afdGiftCard: sumNum((r) => r.cashSummary?.totals.afdGiftCard),
        kioskGiftCard: sumNum((r) => r.cashSummary?.totals.kioskGiftCard),
        totalSales: sumNum((r) => r.cashSummary?.totals.totalSales),
        item_sales: sumNum((r) => r.cashSummary?.totals.item_sales),
        report_canadian_cash: sumNum(
          (r) => r.cashSummary?.totals.report_canadian_cash,
        ),
        missedCpl: sumNum((r) => r.cashSummary?.totals.missedCpl),
        canadian_cash_collected: sumNum(
          (r) => r.cashSummary?.totals.canadian_cash_collected,
        ),
        couponsAccepted: sumNum((r) => r.cashSummary?.totals.couponsAccepted),
        giftCertificates: sumNum((r) => r.cashSummary?.totals.giftCertificates),
        cashOffCoupons: sumNum((r) => r.cashSummary?.totals.cashOffCoupons),
        gasolineCoupons: sumNum((r) => r.cashSummary?.totals.gasolineCoupons),
        otherCoupons: sumNum((r) => r.cashSummary?.totals.otherCoupons),
      },
      handheldDebit: sumNum((r) => r.cashSummary?.handheldDebit),
    },
  }
}

// ── Spreadsheet primitives ────────────────────────────────────────────────────

type Row =
  | { kind: 'row'; label: string; value: number }
  | { kind: 'section'; label: string }
  | { kind: 'subtotal'; label: string; value: number }
  | { kind: 'spacer' }

function SheetRow({ row }: { row: Row }) {
  if (row.kind === 'spacer') {
    return <tr className="h-2" />
  }
  if (row.kind === 'section') {
    return (
      <tr className="bg-muted/40">
        <td
          colSpan={2}
          className="border-b px-3 py-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
        >
          {row.label}
        </td>
      </tr>
    )
  }
  if (row.kind === 'subtotal') {
    return (
      <tr className="bg-muted/20 font-medium">
        <td className="border-b border-t px-3 py-1.5 pl-4 text-sm">
          {row.label}
        </td>
        <td className="border-b border-t px-3 py-1.5 text-right font-mono text-sm tabular-nums">
          {fmtVal(row.value)}
        </td>
      </tr>
    )
  }
  return (
    <tr className="hover:bg-muted/10">
      <td className="border-b px-3 py-1 pl-6 text-sm text-muted-foreground">
        {row.label}
      </td>
      <td className="border-b px-3 py-1 text-right font-mono text-sm tabular-nums">
        {fmtVal(row.value)}
      </td>
    </tr>
  )
}

function CalcSheet({
  title,
  rows,
  total,
  loading,
}: {
  title: string
  rows: Array<Row>
  total: number
  loading: boolean
}) {
  return (
    <div className="min-w-[300px] flex-1 overflow-hidden rounded-md border">
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="bg-muted">
            <th className="border-b-2 px-3 py-2 text-left text-xs font-semibold uppercase tracking-wider">
              {title}
            </th>
            <th className="border-b-2 px-3 py-2 text-right text-xs font-semibold uppercase tracking-wider">
              Amount
            </th>
          </tr>
        </thead>
        <tbody>
          {loading
            ? Array.from({ length: 4 }).map((_, i) => (
                <tr key={i}>
                  <td className="border-b px-3 py-1.5" colSpan={2}>
                    <div className="h-4 animate-pulse rounded bg-muted" />
                  </td>
                </tr>
              ))
            : rows.map((row, i) => <SheetRow key={i} row={row} />)}
        </tbody>
        <tfoot>
          <tr className="bg-muted/30">
            <td className="border-t-2 px-3 py-2.5 font-bold">{title}</td>
            <td className="border-t-2 px-3 py-2.5 text-right font-mono font-bold tabular-nums">
              {loading ? (
                <div className="ml-auto h-4 w-20 animate-pulse rounded bg-muted" />
              ) : (
                fmtVal(total)
              )}
            </td>
          </tr>
        </tfoot>
      </table>
    </div>
  )
}

// Sage deposit workflow (Load Deposit Lines / Create Deposit) is paused
// pending correct deposit-detail filtering — flip back on when resumed.
// let (not const) widens the type to `boolean` so
// @typescript-eslint/no-unnecessary-condition doesn't flag the check below
// as always-false.
// eslint-disable-next-line prefer-const
let SHOW_DEPOSIT_WORKFLOW = false

// ── Route component ───────────────────────────────────────────────────────────

function RouteComponent() {
  const [site, setSite] = useState('Rankin')
  const [date, setDate] = useState(todayIso())
  const [refreshKey, setRefreshKey] = useState(0)
  const [data, setData] = useState<CashRecResponse | null>(null)
  const [aggregatedDates, setAggregatedDates] = useState<Array<string>>([
    todayIso(),
  ])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const [isHoliday, setIsHoliday] = useState(false)
  const [holidayLoading, setHolidayLoading] = useState(false)

  const [sageLoading, setSageLoading] = useState(false)
  const [sageError, setSageError] = useState('')
  const [sageSuccess, setSageSuccess] = useState(false)

  const [depositLoading, setDepositLoading] = useState(false)
  const [depositError, setDepositError] = useState('')
  const [depositSuccess, setDepositSuccess] = useState(false)

  const [depositLines, setDepositLines] = useState<Array<DepositLine>>([])
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set())
  const [depositLinesLoading, setDepositLinesLoading] = useState(false)
  const [depositLinesError, setDepositLinesError] = useState('')

  useEffect(() => {
    if (!site || !date) return
    const ac = new AbortController()
    setLoading(true)
    setError('')
    setData(null)
    setSageSuccess(false)
    setDepositSuccess(false)
    setDepositLines([])
    setSelectedKeys(new Set())
    setDepositLinesError('')

    resolveAggregateDates(site, date)
      .then(async (dates) => {
        setAggregatedDates(dates)

        const responses = await Promise.all(
          dates.map((d) =>
            fetch(
              `${HUB}/api/cash-rec/entries?site=${encodeURIComponent(site)}&date=${encodeURIComponent(d)}`,
              {
                headers: { Authorization: `Bearer ${getExternalToken()}` },
                signal: ac.signal,
              },
            ).then((r) =>
              r.ok ? (r.json() as Promise<CashRecResponse>) : null,
            ),
          ),
        )
        const valid = responses.filter(Boolean) as Array<CashRecResponse>
        setData(valid.length ? sumResponses(valid) : null)

        const tagRes = await fetch(
          `${HUB}/api/cash-rec/tags?site=${encodeURIComponent(site)}&startDate=${date}&endDate=${date}`,
          {
            headers: { Authorization: `Bearer ${getExternalToken()}` },
            signal: ac.signal,
          },
        )
        if (tagRes.ok) {
          const tags = (await tagRes.json()) as Array<{ date: string }>
          setIsHoliday(tags.some((t) => t.date === date))
        }
        setLoading(false)
      })
      .catch((err: unknown) => {
        if (err instanceof Error && err.name === 'AbortError') return
        setError(err instanceof Error ? err.message : 'Failed to load data')
        setLoading(false)
      })

    return () => {
      ac.abort()
    }
  }, [site, date, refreshKey])

  // ── Derived values ──────────────────────────────────────────────────────────

  const sumAmounts = (arr?: Array<BankEntry>) =>
    (arr ?? []).reduce((s, x) => s + (Number(x.amount) || 0), 0)

  const num = (v: number | undefined | null) => v ?? 0

  const gblCreditsFiltered = num(data?.bank?.gblCreditsFiltered)
  const kardpollSales = num(data?.kardpoll?.sales)
  const kardpollAr = num(data?.kardpoll?.ar)
  const kardpollValue = gblCreditsFiltered - (kardpollSales - kardpollAr)

  const miscCreditsTotal = sumAmounts(data?.bank?.miscCredits)
  const gblCreditsTotal = sumAmounts(data?.bank?.gblCredits)
  const merchantFees = num(data?.bank?.merchantFees)
  const ontarioIntTax = num(data?.bank?.ontarioIntegratedTax)
  const transferFrom = num(data?.bank?.transferFrom)
  const nightDeposit = num(data?.bank?.nightDeposit)
  const handheldDebit = num(data?.cashSummary?.handheldDebit)
  const totalPos = num(data?.cashSummary?.totals.totalPos)
  const afdGiftCard = num(data?.cashSummary?.totals.afdGiftCard)
  const kioskGiftCard = num(data?.cashSummary?.totals.kioskGiftCard)

  const bankCrBal =
    miscCreditsTotal +
    gblCreditsTotal +
    merchantFees -
    gblCreditsFiltered -
    handheldDebit -
    ontarioIntTax -
    transferFrom -
    nightDeposit

  const bankPosRec = totalPos - afdGiftCard - kioskGiftCard
  const gblValue = bankCrBal - bankPosRec

  const totalSales = num(data?.cashSummary?.totals.totalSales)
  const itemSales = num(data?.cashSummary?.totals.item_sales)
  const reportedCanadianCash = num(
    data?.cashSummary?.totals.report_canadian_cash,
  )
  const missedCpl = num(data?.cashSummary?.totals.missedCpl)
  const canadianCashCollected = num(
    data?.cashSummary?.totals.canadian_cash_collected,
  )
  const couponsAccepted = num(data?.cashSummary?.totals.couponsAccepted)
  const giftCertificates = num(data?.cashSummary?.totals.giftCertificates)
  const cashOffCoupons = num(data?.cashSummary?.totals.cashOffCoupons)
  const gasolineCoupons = num(data?.cashSummary?.totals.gasolineCoupons)
  const otherCoupons = num(data?.cashSummary?.totals.otherCoupons)

  const gblSales = totalSales - itemSales - reportedCanadianCash - missedCpl
  const cashSales = reportedCanadianCash
  const storeSales = itemSales
  const safeDep = canadianCashCollected
  const gcRedemption = afdGiftCard + kioskGiftCard
  // Mirrors Hub's Coupons column (cash-rec entries.tsx / index.tsx) — every
  // coupon component must be included here or Desk and Hub disagree.
  const loyalty =
    couponsAccepted +
    giftCertificates +
    cashOffCoupons +
    gasolineCoupons +
    otherCoupons

  // ── Holiday toggle ──────────────────────────────────────────────────────────

  async function handleToggleHoliday() {
    setHolidayLoading(true)
    try {
      if (isHoliday) {
        await fetch(
          `${HUB}/api/cash-rec/tags?site=${encodeURIComponent(site)}&date=${encodeURIComponent(date)}`,
          {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${getExternalToken()}` },
          },
        )
      } else {
        await fetch(`${HUB}/api/cash-rec/tags`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${getExternalToken()}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ site, date }),
        })
      }
      setRefreshKey((k) => k + 1)
    } finally {
      setHolidayLoading(false)
    }
  }

  // ── Sage Other Receipt handler ──────────────────────────────────────────────

  async function handleCreateSageReceipt() {
    if (!data) return
    setSageLoading(true)
    setSageError('')
    setSageSuccess(false)

    try {
      const tokenRes = await apiFetch('/api/sage/connect', { method: 'POST' })
      if (!tokenRes.ok) throw new Error('Failed to get Sage token')
      const { access_token: sageToken } = (await tokenRes.json()) as {
        access_token: string
      }

      const locRes = await fetch(`${HUB}/api/locations`, {
        headers: { Authorization: `Bearer ${getExternalToken()}` },
      })
      if (!locRes.ok) throw new Error('Failed to fetch Hub locations')
      const locations = (await locRes.json()) as Array<{
        stationName: string
        site?: string
        sageEntityKey?: string
        sellsLottery?: boolean
      }>
      const loc = locations.find((l) => (l.site ?? l.stationName) === site)
      if (!loc?.sageEntityKey)
        throw new Error(`No Sage entity key configured for "${site}"`)

      const entityRes = await apiFetch(
        `/api/sage/entity/${loc.sageEntityKey}`,
        {
          headers: { 'X-Sage-Token': sageToken },
        },
      )
      if (!entityRes.ok) throw new Error('Failed to fetch Sage entity')
      const entityData = (await entityRes.json()) as {
        'ia::result': { id: string }
      }
      const locationId = entityData['ia::result'].id
      if (!locationId) throw new Error('Could not resolve Sage location ID')

      const dayEntryRes = await fetch(
        `${HUB}/api/cash-rec/entries?site=${encodeURIComponent(site)}&date=${encodeURIComponent(date)}`,
        { headers: { Authorization: `Bearer ${getExternalToken()}` } },
      )
      if (!dayEntryRes.ok && loc.sellsLottery === true) {
        throw new Error('Failed to fetch Hub daily entries for lottery totals')
      }
      const dayEntry: CashRecResponse | null = dayEntryRes.ok
        ? ((await dayEntryRes.json()) as CashRecResponse)
        : null

      const rn = (v: number | undefined | null) => v ?? 0
      const sumAmt = (arr?: Array<BankEntry>) =>
        (arr ?? []).reduce((s, x) => s + (Number(x.amount) || 0), 0)

      const d_gblCreditsFiltered = rn(dayEntry?.bank?.gblCreditsFiltered)
      const d_kardpollSales = rn(dayEntry?.kardpoll?.sales)
      const d_kardpollAr = rn(dayEntry?.kardpoll?.ar)
      const d_miscCreditsTotal = sumAmt(dayEntry?.bank?.miscCredits)
      const d_gblCreditsTotal = sumAmt(dayEntry?.bank?.gblCredits)
      const d_merchantFees = rn(dayEntry?.bank?.merchantFees)
      const d_ontarioIntTax = rn(dayEntry?.bank?.ontarioIntegratedTax)
      const d_transferFrom = rn(dayEntry?.bank?.transferFrom)
      const d_nightDeposit = rn(dayEntry?.bank?.nightDeposit)
      const d_handheldDebit = rn(dayEntry?.cashSummary?.handheldDebit)
      const d_totalPos = rn(dayEntry?.cashSummary?.totals.totalPos)
      const d_afdGiftCard = rn(dayEntry?.cashSummary?.totals.afdGiftCard)
      const d_kioskGiftCard = rn(dayEntry?.cashSummary?.totals.kioskGiftCard)
      const d_totalSales = rn(dayEntry?.cashSummary?.totals.totalSales)
      const d_itemSales = rn(dayEntry?.cashSummary?.totals.item_sales)
      const d_reportedCanadianCash = rn(
        dayEntry?.cashSummary?.totals.report_canadian_cash,
      )
      const d_missedCpl = rn(dayEntry?.cashSummary?.totals.missedCpl)
      const d_canadianCashCollected = rn(
        dayEntry?.cashSummary?.totals.canadian_cash_collected,
      )
      const d_couponsAccepted = rn(
        dayEntry?.cashSummary?.totals.couponsAccepted,
      )
      const d_giftCertificates = rn(
        dayEntry?.cashSummary?.totals.giftCertificates,
      )
      const d_cashOffCoupons = rn(dayEntry?.cashSummary?.totals.cashOffCoupons)
      const d_gasolineCoupons = rn(
        dayEntry?.cashSummary?.totals.gasolineCoupons,
      )
      const d_otherCoupons = rn(dayEntry?.cashSummary?.totals.otherCoupons)
      const d_gst = rn(dayEntry?.cashSummary?.totals.gst)
      const d_rst = rn(dayEntry?.cashSummary?.totals.pst)

      const d_bankCrBal =
        d_miscCreditsTotal +
        d_gblCreditsTotal +
        d_merchantFees -
        d_gblCreditsFiltered -
        d_handheldDebit -
        d_ontarioIntTax -
        d_transferFrom -
        d_nightDeposit
      const d_bankPosRec = d_totalPos - d_afdGiftCard - d_kioskGiftCard
      // The tax gets its own GST and RST lines, so it comes out of GBL Sales.
      const d_gblSales =
        d_totalSales -
        d_itemSales -
        d_reportedCanadianCash -
        d_missedCpl -
        d_gst -
        d_rst
      const d_kardpollValue =
        d_gblCreditsFiltered - (d_kardpollSales - d_kardpollAr)
      const d_gblValue = d_bankCrBal - d_bankPosRec
      const d_gcRedemption = d_afdGiftCard + d_kioskGiftCard
      const d_loyalty =
        d_couponsAccepted +
        d_giftCertificates +
        d_cashOffCoupons +
        d_gasolineCoupons +
        d_otherCoupons

      const [poRes, kardpollRes] = await Promise.all([
        fetch(
          // Hub's deployed /api/purchase-orders route only reads `stationName`
          // — it doesn't yet alias `site`, so a `site`-only request silently
          // matches zero documents. Send both until the backend alias fix ships.
          `${HUB}/api/purchase-orders?startDate=${date}&endDate=${date}&site=${encodeURIComponent(site)}&stationName=${encodeURIComponent(site)}`,
          { headers: { Authorization: `Bearer ${getExternalToken()}` } },
        ).then((r) =>
          r.ok ? (r.json() as Promise<Array<ArRow>>) : ([] as Array<ArRow>),
        ),
        fetch(
          `${HUB}/api/cash-rec/kardpoll-entries?site=${encodeURIComponent(site)}&date=${encodeURIComponent(date)}`,
          { headers: { Authorization: `Bearer ${getExternalToken()}` } },
        ).then(async (r) => {
          if (!r.ok) return [] as Array<ArRow>
          const doc = (await r.json()) as { ar_rows?: Array<ArRow> }
          return Array.isArray(doc.ar_rows) ? doc.ar_rows : ([] as Array<ArRow>)
        }),
      ])

      const isGpmc = (row: ArRow) =>
        (row.customerName ?? row.customer ?? '').toUpperCase().includes('GPMC')

      const allArRows = [...poRes, ...kardpollRes]
      const gpmcRows = allArRows.filter(isGpmc)
      const nonGpmcTotal = allArRows
        .filter((r) => !isGpmc(r))
        .reduce((s, r) => s + (Number(r.amount) || 0), 0)

      const receiptLines = buildReceiptLines({
        site,
        dateLabel: format(parseISO(date), 'dd/MM/yyyy'),
        gblSales: d_gblSales,
        cashSales: d_reportedCanadianCash,
        kardpollSales: d_kardpollSales,
        ontarioIntegratedTax: d_ontarioIntTax,
        gst: d_gst,
        rst: d_rst,
        storeSales: d_itemSales,
        lottery:
          loc.sellsLottery === true
            ? {
                sales:
                  rn(dayEntry?.cashSummary?.totals.onlineLottoTotal) +
                  rn(dayEntry?.cashSummary?.totals.instantLottTotal),
                payout: rn(dayEntry?.cashSummary?.totals.lottoPayout),
              }
            : undefined,
        safeDeposit: d_canadianCashCollected,
        nightDeposit: d_nightDeposit,
        gcRedemption: d_gcRedemption,
        loyalty: d_loyalty,
        nonGpmcArTotal: nonGpmcTotal,
        gpmcArRows: gpmcRows.map((row) => ({
          name: row.customerName ?? row.customer ?? 'GPMC',
          amount: Number(row.amount) || 0,
        })),
        kardpollValue: d_kardpollValue,
        gblValue: d_gblValue,
        tillOverShort: tillOverShortFor({
          adjustedOverShort: dayEntry?.adjustedOverShort,
          canadianCashCollected: d_canadianCashCollected,
          reportedCanadianCash: d_reportedCanadianCash,
          handheldDebit: d_handheldDebit,
          unsettledPrepays: rn(dayEntry?.cashSummary?.unsettledPrepays),
        }),
      })

      const lines = receiptLines.map((l, i) => ({
        status: 'active',
        amount: l.amount.toFixed(2),
        txnAmount: l.amount.toFixed(2),
        description: l.description,
        lineNumber: i + 1,
        isTax: false,
        glAccount: { id: l.glAccount },
        dimensions: {
          location: { id: locationId },
        },
      }))

      const payload = {
        payer: 'Daily Sales',
        txnDate: date,
        txnPaidDate: date,
        description: `Cash Management - ${site} - ${date}`,
        baseCurrency: 'CAD',
        currency: 'CAD',
        txnCurrency: 'CAD',
        reconciliationState: 'uncleared',
        isInclusiveTax: false,
        undepositedGLAccount: { id: '10019' },
        paymentMethod: 'eft',
        depositDate: date,
        exchangeRate: {
          date,
          typeId: null,
          rate: 1,
        },
        lines,
      }

      const receiptRes = await apiFetch('/api/sage/other-receipt', {
        method: 'POST',
        headers: {
          'X-Sage-Token': sageToken,
          'X-Sage-Entity': locationId,
        },
        body: JSON.stringify(payload),
      })

      if (!receiptRes.ok) {
        const body = (await receiptRes.json().catch(() => ({}))) as Record<
          string,
          unknown
        >
        console.error(
          '[other-receipt] Sage error body:',
          JSON.stringify(body, null, 2),
        )
        const detail =
          (body['ia::error'] as { message?: string } | undefined)?.message ??
          (body.message as string | undefined) ??
          JSON.stringify(body)
        throw new Error(`Sage ${receiptRes.status}: ${detail}`)
      }

      setSageSuccess(true)
    } catch (err: unknown) {
      setSageError(
        err instanceof Error ? err.message : 'Failed to create Sage entry',
      )
    } finally {
      setSageLoading(false)
    }
  }

  // ── Load deposit lines ──────────────────────────────────────────────────────

  async function handleLoadDepositLines() {
    setDepositLinesLoading(true)
    setDepositLinesError('')
    setDepositLines([])
    setSelectedKeys(new Set())

    try {
      const tokenRes = await apiFetch('/api/sage/connect', { method: 'POST' })
      if (!tokenRes.ok) throw new Error('Failed to get Sage token')
      const { access_token: sageToken } = (await tokenRes.json()) as {
        access_token: string
      }

      const locRes = await fetch(`${HUB}/api/locations`, {
        headers: { Authorization: `Bearer ${getExternalToken()}` },
      })
      if (!locRes.ok) throw new Error('Failed to fetch Hub locations')
      const locations = (await locRes.json()) as Array<{
        stationName: string
        site?: string
        sageEntityKey?: string
      }>
      const loc = locations.find((l) => (l.site ?? l.stationName) === site)
      if (!loc?.sageEntityKey)
        throw new Error(`No Sage entity key configured for "${site}"`)

      const entityRes = await apiFetch(
        `/api/sage/entity/${loc.sageEntityKey}`,
        { headers: { 'X-Sage-Token': sageToken } },
      )
      if (!entityRes.ok) throw new Error('Failed to fetch Sage entity')
      const entityData = (await entityRes.json()) as {
        'ia::result': { id: string }
      }
      const locationId = entityData['ia::result'].id
      if (!locationId) throw new Error('Could not resolve Sage location ID')

      const endDate = date
      const startDate = format(subMonths(parseISO(date), 1), 'yyyy-MM-dd')

      const linesRes = await apiFetch(
        `/api/sage/deposit-lines?startDate=${startDate}&endDate=${endDate}`,
        { headers: { 'X-Sage-Token': sageToken, 'X-Sage-Entity': locationId } },
      )
      if (!linesRes.ok) throw new Error('Failed to fetch deposit lines')
      const linesData = (await linesRes.json()) as {
        'ia::result': Array<DepositLine> | null | undefined
      }
      setDepositLines(linesData['ia::result'] ?? [])
    } catch (err: unknown) {
      setDepositLinesError(
        err instanceof Error ? err.message : 'Failed to load deposit lines',
      )
    } finally {
      setDepositLinesLoading(false)
    }
  }

  function handleToggleEntry(key: string) {
    setSelectedKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  function handleToggleAll() {
    setSelectedKeys((prev) =>
      prev.size === depositLines.length
        ? new Set()
        : new Set(depositLines.map((l) => l.key)),
    )
  }

  // ── Sage Deposit handler ────────────────────────────────────────────────────

  async function handleCreateSageDeposit() {
    if (!data) return
    setDepositLoading(true)
    setDepositError('')
    setDepositSuccess(false)

    try {
      const tokenRes = await apiFetch('/api/sage/connect', { method: 'POST' })
      if (!tokenRes.ok) throw new Error('Failed to get Sage token')
      const { access_token: sageToken } = (await tokenRes.json()) as {
        access_token: string
      }

      const locRes = await fetch(`${HUB}/api/locations`, {
        headers: { Authorization: `Bearer ${getExternalToken()}` },
      })
      if (!locRes.ok) throw new Error('Failed to fetch Hub locations')
      const locations = (await locRes.json()) as Array<{
        stationName: string
        site?: string
        sageEntityKey?: string
      }>
      const loc = locations.find((l) => (l.site ?? l.stationName) === site)
      if (!loc?.sageEntityKey)
        throw new Error(`No Sage entity key configured for "${site}"`)

      const entityRes = await apiFetch(
        `/api/sage/entity/${loc.sageEntityKey}`,
        { headers: { 'X-Sage-Token': sageToken } },
      )
      if (!entityRes.ok) throw new Error('Failed to fetch Sage entity')
      const entityData = (await entityRes.json()) as {
        'ia::result': { id: string }
      }
      const locationId = entityData['ia::result'].id
      if (!locationId) throw new Error('Could not resolve Sage location ID')

      const bankAccountId = SITE_BANK_ACCOUNTS[site]
      if (!bankAccountId)
        throw new Error(`No bank account configured for "${site}"`)

      const payload = {
        bankAccount: { id: bankAccountId },
        txnDate: date,
        details: Array.from(selectedKeys).map((key) => ({ key })),
      }

      const depositRes = await apiFetch('/api/sage/deposit', {
        method: 'POST',
        headers: {
          'X-Sage-Token': sageToken,
          'X-Sage-Entity': locationId,
        },
        body: JSON.stringify(payload),
      })

      if (!depositRes.ok) {
        const body = (await depositRes.json().catch(() => ({}))) as Record<
          string,
          unknown
        >
        console.error(
          '[deposit] Sage error body:',
          JSON.stringify(body, null, 2),
        )
        const detail =
          (body['ia::error'] as { message?: string } | undefined)?.message ??
          (body.message as string | undefined) ??
          JSON.stringify(body)
        throw new Error(`Sage ${depositRes.status}: ${detail}`)
      }

      setDepositSuccess(true)
    } catch (err: unknown) {
      setDepositError(
        err instanceof Error ? err.message : 'Failed to create Sage deposit',
      )
    } finally {
      setDepositLoading(false)
    }
  }

  // ── Row definitions ─────────────────────────────────────────────────────────

  const kardpollRows: Array<Row> = [
    { kind: 'row', label: 'GBL Credits Filtered', value: gblCreditsFiltered },
    { kind: 'row', label: 'Less: Kardpoll Sales', value: -kardpollSales },
    { kind: 'row', label: 'Add: Kardpoll AR', value: kardpollAr },
  ]

  const gblRows: Array<Row> = [
    { kind: 'section', label: 'Bank Credit Balance' },
    { kind: 'row', label: 'Misc Credits', value: miscCreditsTotal },
    { kind: 'row', label: 'GBL Credits', value: gblCreditsTotal },
    { kind: 'row', label: 'Merchant Fees', value: merchantFees },
    {
      kind: 'row',
      label: 'Less: GBL Credits Filtered',
      value: -gblCreditsFiltered,
    },
    { kind: 'row', label: 'Less: Handheld Debit', value: -handheldDebit },
    {
      kind: 'row',
      label: 'Less: Ontario Integrated Tax',
      value: -ontarioIntTax,
    },
    { kind: 'row', label: 'Less: Transfer From', value: -transferFrom },
    { kind: 'row', label: 'Less: Night Deposit', value: -nightDeposit },
    { kind: 'subtotal', label: 'Bank Cr. Balance', value: bankCrBal },
    { kind: 'spacer' },
    { kind: 'section', label: 'Bank POS Rec' },
    { kind: 'row', label: 'Total POS', value: totalPos },
    { kind: 'row', label: 'Less: AFD Gift Card', value: -afdGiftCard },
    { kind: 'row', label: 'Less: Kiosk Gift Card', value: -kioskGiftCard },
    { kind: 'subtotal', label: 'Bank POS Rec', value: bankPosRec },
  ]

  const selectedDow = getDay(parseISO(date))
  const isAutoTagged =
    selectedDow === 0 || selectedDow === 5 || selectedDow === 6

  // ── Render ──────────────────────────────────────────────────────────────────

  return (
    <div className="flex h-full flex-col gap-6 overflow-auto p-6">
      <h2 className="text-2xl font-semibold">Cash Management</h2>

      <div className="flex flex-wrap items-end gap-4">
        <SitePicker value={site} onValueChange={setSite} />

        <div className="flex flex-col gap-1">
          <span className="text-xs uppercase tracking-wide text-muted-foreground">
            Date
          </span>
          <Popover>
            <PopoverTrigger asChild>
              <Button
                variant="outline"
                className={cn('w-[180px] justify-start text-left font-normal')}
              >
                <CalendarIcon className="mr-2 h-4 w-4" />
                {date ? format(parseISO(date), 'MMM d, yyyy') : 'Pick a date'}
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-auto p-0" align="start">
              <Calendar
                mode="single"
                selected={date ? parseISO(date) : undefined}
                onSelect={(d) => {
                  if (d) setDate(format(d, 'yyyy-MM-dd'))
                }}
                initialFocus
              />
            </PopoverContent>
          </Popover>
        </div>

        {!isAutoTagged && (
          <div className="flex flex-col gap-1">
            <span className="text-xs uppercase tracking-wide text-muted-foreground">
              Holiday
            </span>
            <Button
              variant={isHoliday ? 'default' : 'outline'}
              size="sm"
              onClick={() => void handleToggleHoliday()}
              disabled={holidayLoading || loading}
            >
              {holidayLoading
                ? 'Saving…'
                : isHoliday
                  ? 'Remove Holiday Tag'
                  : 'Mark as Holiday'}
            </Button>
          </div>
        )}
      </div>

      {aggregatedDates.length > 1 && (
        <p className="text-sm text-muted-foreground">
          Aggregating {aggregatedDates.length} days:{' '}
          {aggregatedDates
            .map((d) => format(parseISO(d), 'EEE MMM d'))
            .join(', ')}
        </p>
      )}

      {error && <p className="text-sm text-destructive">{error}</p>}

      <div className="flex flex-wrap gap-6">
        <CalcSheet
          title="KARDPOLL"
          rows={kardpollRows}
          total={kardpollValue}
          loading={loading}
        />
        <CalcSheet
          title="GBL"
          rows={gblRows}
          total={gblValue}
          loading={loading}
        />
      </div>

      <div className="flex items-center gap-4">
        <Button
          onClick={() => void handleCreateSageReceipt()}
          disabled={!data || loading || sageLoading}
        >
          {sageLoading ? 'Creating…' : 'Create Other Receipt in Sage'}
        </Button>
        {sageSuccess && (
          <p className="text-sm text-green-600">
            Other Receipt created as draft in Sage.
          </p>
        )}
        {sageError && <p className="text-sm text-destructive">{sageError}</p>}
      </div>

      {SHOW_DEPOSIT_WORKFLOW && (
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-4">
          <Button
            variant="outline"
            onClick={() => void handleLoadDepositLines()}
            disabled={depositLinesLoading}
          >
            {depositLinesLoading ? 'Loading…' : 'Load Deposit Lines'}
          </Button>
          {depositLinesError && (
            <p className="text-sm text-destructive">{depositLinesError}</p>
          )}
        </div>

        {depositLines.length > 0 && (
          <div className="overflow-hidden rounded-md border">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="bg-muted">
                  <th className="border-b-2 px-3 py-2 text-left">
                    <input
                      type="checkbox"
                      checked={
                        depositLines.length > 0 &&
                        selectedKeys.size === depositLines.length
                      }
                      onChange={handleToggleAll}
                    />
                  </th>
                  {[
                    'Date',
                    'Type',
                    'Payer',
                    'Amount',
                    'Description',
                  ].map((h) => (
                    <th
                      key={h}
                      className="border-b-2 px-3 py-2 text-left text-xs font-semibold uppercase tracking-wider"
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {depositLines.map((line) => (
                  <tr
                    key={line.key}
                    className="cursor-pointer hover:bg-muted/10"
                    onClick={() => handleToggleEntry(line.key)}
                  >
                    <td className="border-b px-3 py-1.5">
                      <input
                        type="checkbox"
                        checked={selectedKeys.has(line.key)}
                        onChange={() => handleToggleEntry(line.key)}
                        onClick={(e) => e.stopPropagation()}
                      />
                    </td>
                    <td className="border-b px-3 py-1.5 text-sm text-muted-foreground">
                      {line.date ? format(new Date(line.date), 'MMM d, yyyy') : '—'}
                    </td>
                    <td className="border-b px-3 py-1.5 text-sm text-muted-foreground">
                      {line.source === 'ar-payment' ? 'AR Payment' : 'Other Receipt'}
                    </td>
                    <td className="border-b px-3 py-1.5 text-sm text-muted-foreground">
                      {line.payer ?? '—'}
                    </td>
                    <td className="border-b px-3 py-1.5 text-right font-mono text-sm tabular-nums">
                      {line.amount != null ? fmtVal(Number(line.amount)) : '—'}
                    </td>
                    <td className="border-b px-3 py-1.5 text-sm text-muted-foreground">
                      {line.description ?? '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="flex items-center gap-4">
          <Button
            onClick={() => void handleCreateSageDeposit()}
            disabled={selectedKeys.size === 0 || depositLoading}
          >
            {depositLoading
              ? 'Creating…'
              : `Create Deposit in Sage${selectedKeys.size > 0 ? ` (${selectedKeys.size})` : ''}`}
          </Button>
          {depositSuccess && (
            <p className="text-sm text-green-600">
              Deposit created as draft in Sage.
            </p>
          )}
          {depositError && (
            <p className="text-sm text-destructive">{depositError}</p>
          )}
        </div>
      </div>
      )}
    </div>
  )
}
