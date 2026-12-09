/**
 * §TEST: §PHASE-B/HIGH-4.2 — Cash vs Credit sales split + walk-in cash capture.
 *
 * Run: bun tests/unit/phase-b-cash-credit-split.test.ts
 *
 * Pins:
 *   1. computeSalesMixAmounts — cash = SUM(amountPaid), credit = SUM(amountDue).
 *   2. shouldRecordWalkInCashSale — the walk-in POS ledger-row guard
 *      (sales/retail only, no party, NOT SalePad, cash received > 0).
 *   3. EOD capture: a walk-in cash sale produces a type='credit' row the EOD
 *      collections aggregate (groupBy type) picks up.
 *   4. Cash-In subtype lists stay in sync with the shared contract
 *      (dashboard card SQL + chart JS must include walk_in_cash_sale).
 */
export {}

// ─── Test Runner ───────────────────────────────────────────────────────────
let passed = 0
let failed = 0

function assert(condition: boolean, message: string) {
  if (condition) {
    console.log(`  ✅ ${message}`)
    passed++
  } else {
    console.log(`  ❌ ${message}`)
    failed++
  }
}

function approxEqual(a: number, b: number, tolerance = 0.005): boolean {
  return Math.abs(a - b) < tolerance
}

const fs = await import('fs')

const {
  computeSalesMixAmounts,
  shouldRecordWalkInCashSale,
  CASH_IN_SUBTYPES,
  WALK_IN_CASH_SALE_SUBTYPE,
} = await import('../../src/lib/sales-mix')

// ─── 1. Cash/credit split math ────────────────────────────────────────────
{
  const mix = computeSalesMixAmounts([
    { amountPaid: 500, amountDue: 0 },     // full cash sale
    { amountPaid: 0, amountDue: 700 },    // full credit sale
    { amountPaid: 200, amountDue: 300 }, // partial
  ])
  assert(approxEqual(mix.cashSales, 700), 'cashSales = 500 + 200 = 700')
  assert(approxEqual(mix.creditSales, 1000), 'creditSales = 700 + 300 = 1000')
  // Overpaid invoice: cash counts the full paid amount; credit 0.
  const over = computeSalesMixAmounts([{ amountPaid: 2500, amountDue: 0 }])
  assert(approxEqual(over.cashSales, 2500) && approxEqual(over.creditSales, 0), 'overpayment counts fully as cash (advance held)')
  // Guarded garbage input
  const dirty = computeSalesMixAmounts([
    { amountPaid: NaN, amountDue: -50 },
    { amountPaid: 100, amountDue: 40 },
  ])
  assert(approxEqual(dirty.cashSales, 100) && approxEqual(dirty.creditSales, 40), 'NaN/negative rows are ignored, not propagated')
}

// ─── 2. Walk-in cash capture guard ────────────────────────────────────────
{
  const yes = shouldRecordWalkInCashSale({
    isPurchase: false, invoiceType: 'sales', partyId: null, salePadMode: false, amountPaid: 300,
  })
  assert(yes === true, 'walk-in cash sale (no party, sales) → ledger row recorded')
  const retailYes = shouldRecordWalkInCashSale({
    isPurchase: false, invoiceType: 'retail', partyId: null, salePadMode: undefined, amountPaid: 120,
  })
  assert(retailYes === true, 'retail walk-in cash sale → recorded')

  assert(shouldRecordWalkInCashSale({ isPurchase: true, invoiceType: 'purchase', partyId: null, salePadMode: false, amountPaid: 300 }) === false,
    'purchase invoice → never (cash OUT, not cash-in)')
  assert(shouldRecordWalkInCashSale({ isPurchase: false, invoiceType: 'challan', partyId: null, salePadMode: false, amountPaid: 300 }) === false,
    'challan (delivery note) → never')
  assert(shouldRecordWalkInCashSale({ isPurchase: false, invoiceType: 'sales', partyId: 'party_1', salePadMode: false, amountPaid: 300 }) === false,
    'party sale → never (party invoices already create ledger rows)')
  assert(shouldRecordWalkInCashSale({ isPurchase: false, invoiceType: 'sales', partyId: null, salePadMode: true, amountPaid: 300 }) === false,
    'SalePad walk-in → never (SalePad writes its own Cash Sale row — double-capture guard)')
  assert(shouldRecordWalkInCashSale({ isPurchase: false, invoiceType: 'sales', partyId: null, salePadMode: false, amountPaid: 0 }) === false,
    'fully-credit walk-in (no cash) → no cash row')
}

// ─── 3. EOD capture simulation (groupBy type over generated rows) ──────────
{
  // Mirrors /api/dashboard/eod-summary's txByType.get('credit') aggregation.
  const txns: Array<{ type: string; subtype: string | null; amount: number; partyId: string | null }> = []
  // The row createInvoice now writes for a walk-in cash sale:
  txns.push({ type: 'credit', subtype: WALK_IN_CASH_SALE_SUBTYPE, amount: 450, partyId: null })
  // A customer collection (money in) also exists today:
  txns.push({ type: 'credit', subtype: 'customer_collection', amount: 200, partyId: 'p1' })
  // A credit sale ledger row (receivable, NOT cash):
  txns.push({ type: 'sale', subtype: 'credit_sale', amount: 800, partyId: 'p1' })

  const byType = new Map<string, number>()
  for (const t of txns) byType.set(t.type, (byType.get(t.type) ?? 0) + t.amount)
  const collections = byType.get('credit') ?? 0
  assert(approxEqual(collections, 650), 'EOD collections sees walk-in cash (450) + collection (200) = 650')
  // Before Phase B the walk-in row did not exist → collections showed only 200.

  // Cash-In card aggregation (dashboard CASH_IN_SUBTYPES filter):
  const cashIn = txns
    .filter((t) => t.type === 'credit' && (CASH_IN_SUBTYPES as readonly string[]).includes(t.subtype as string))
    .reduce((s, t) => s + t.amount, 0)
  assert(approxEqual(cashIn, 650), 'Cash-In trend includes walk_in_cash_sale + customer_collection')
}

// ─── 4. Contract sync: routes must include the walk-in subtype ────────────
{
  const dashboardSrc = fs.readFileSync('src/app/api/dashboard/route.ts', 'utf-8')
  // Card SQL list:
  const cardSqlList = /transactionSubtype" IN \(\s*'manual_cash_in', 'customer_collection', 'customer_advance', 'online_order_prepaid', 'walk_in_cash_sale'/.test(dashboardSrc)
  assert(!!cardSqlList, 'dashboard card SQL cash-in list includes walk_in_cash_sale')
  // Chart JS list:
  const chartList = dashboardSrc.match(/CASH_IN_SUBTYPES = \['manual_cash_in', 'customer_collection', 'customer_advance', 'online_order_prepaid', 'walk_in_cash_sale'\]/)
  assert(!!chartList, 'dashboard chart JS cash-in list includes walk_in_cash_sale')
  // Invoice service writes the row:
  const invoiceSvcSrc = fs.readFileSync('src/lib/invoice-service.ts', 'utf-8')
  assert(invoiceSvcSrc.includes('WALK_IN_CASH_SALE_SUBTYPE'), 'invoice-service writes the walk-in cash row via the shared constant')
  assert(invoiceSvcSrc.includes('shouldRecordWalkInCashSale({'), 'invoice-service routes the decision through the pure guard')
  // Reports exposes the split:
  const reportsSrc = fs.readFileSync('src/app/api/reports/route.ts', 'utf-8')
  assert(reportsSrc.includes('amountPaid: true') && reportsSrc.includes('amountDue: true'), 'reports sales aggregate sums amountPaid + amountDue')
  assert(reportsSrc.includes('salesMix'), 'reports response carries salesMix')
  // Dashboard response carries the range split:
  assert(dashboardSrc.includes('rangeCashSales') && dashboardSrc.includes('rangeCreditSales'), 'dashboard response carries rangeCashSales + rangeCreditSales')
}

// ─── 5. creditGiven fix (paymentMode heuristic retired) ────────────────────
{
  const dashboardSrc = fs.readFileSync('src/app/api/dashboard/route.ts', 'utf-8')
  assert(!dashboardSrc.includes("inv.paymentMode === 'credit'"), 'creditGiven no longer uses the paymentMode label heuristic')
  assert(dashboardSrc.includes('const creditGiven = creditSales'), 'creditGiven now measures actual credit extended (SUM amountDue)')
}

// ─── Summary ───────────────────────────────────────────────────────────────
console.log('\n==================================================')
console.log(`✅ Passed: ${passed}`)
console.log(`❌ Failed: ${failed}`)
console.log('==================================================')

if (failed > 0) process.exit(1)
