// BizLedger — §PHASE-B/HIGH-4.2: Cash vs Credit sales split (shared semantics).
//
// Single source of truth for the cash/credit sales-mix contract, used by:
//   - /api/reports        (P&L salesMix — SQL _sum mirrors computeSalesMixAmounts)
//   - /api/dashboard      (range cards + per-bucket trend via computeSalesMixAmounts)
//   - invoice-service     (shouldRecordWalkInCashSale — walk-in POS capture)
//
// §DEFINITIONS (Vyapar "Cash vs Credit" report standard):
//   cashSales   = SUM(amountPaid)  — money that came in AT sale time
//   creditSales = SUM(amountDue)   — the credit extended (receivable booked)
//   Overpaid invoices (amountPaid > grandTotal) count the full paid amount as
//   cash-in — the excess is an advance the merchant holds, not credit.
//
// §WALK-IN CASH CAPTURE (the EOD blind spot):
//   Regular POS walk-in sales (no party) created NO Transaction row, so the
//   Day Summary (EOD) collections and the Cash-In trend missed that cash
//   entirely. Walk-in cash sales now record a dedicated ledger row
//   (type='credit', transactionSubtype='walk_in_cash_sale') — EOD picks it
//   up via the type='credit' aggregate; the dashboard cash-in lists include
//   the subtype. SalePad walk-ins keep their own pre-existing
//   'Cash Sale' ledger row (double-capture guard).

export interface SalesMixInvoiceLite {
  amountPaid: number
  amountDue: number
}

export interface SalesMix {
  cashSales: number
  creditSales: number
}

/**
 * Pure cash/credit split over an invoice list. Guarded against NaN/negative
 * inputs (treated as 0) so a bad row can never poison the aggregate.
 * Results rounded to 2dp (money display).
 */
export function computeSalesMixAmounts(invoices: SalesMixInvoiceLite[]): SalesMix {
  let cash = 0
  let credit = 0
  for (const inv of invoices) {
    const paid = Number(inv.amountPaid)
    const due = Number(inv.amountDue)
    if (Number.isFinite(paid) && paid > 0) cash += paid
    if (Number.isFinite(due) && due > 0) credit += due
  }
  return {
    cashSales: Math.round(cash * 100) / 100,
    creditSales: Math.round(credit * 100) / 100,
  }
}

export interface WalkInCashSaleCheckInput {
  /** Invoice direction — purchases extend no credit and take no cash-in. */
  isPurchase: boolean
  /** 'sales' | 'retail' | 'challan' | 'purchase' */
  invoiceType: string
  /** Walk-in = no party attached. */
  partyId: string | null | undefined
  /** SalePad already writes its own 'Cash Sale' ledger row for walk-ins. */
  salePadMode: boolean | undefined
  /** Cash actually received at sale time. */
  amountPaid: number
}

/**
 * Should the invoice path ALSO record a walk-in cash-sale Transaction row?
 *
 * Guards:
 *   - sales/retail invoices only (challan = delivery note, no cash)
 *   - no party (walk-in) — party invoices already create ledger rows
 *   - NOT SalePad mode (its own walk-in row would double-capture)
 *   - some cash actually received
 */
export function shouldRecordWalkInCashSale(input: WalkInCashSaleCheckInput): boolean {
  if (input.isPurchase) return false
  if (input.invoiceType !== 'sales' && input.invoiceType !== 'retail') return false
  if (input.partyId) return false
  if (input.salePadMode === true) return false
  return Number.isFinite(input.amountPaid) && input.amountPaid > 0
}

/** The authoritative subtype used for the walk-in cash-sale ledger row. */
export const WALK_IN_CASH_SALE_SUBTYPE = 'walk_in_cash_sale'

/**
 * §CASH-IN-SUBTYPES: the authoritative set of Transaction subtypes that
 * represent real money reaching the drawer. Mirrors (and extends) the
 * dashboard card's SQL list — keep the two in sync.
 */
export const CASH_IN_SUBTYPES = [
  'manual_cash_in',
  'customer_collection',
  'customer_advance',
  'online_order_prepaid',
  WALK_IN_CASH_SALE_SUBTYPE,
] as const
