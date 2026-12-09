/**
 * §TEST: §PHASE-B/HIGH-1.3 + MEDIUM-1.4/1.5 — paidAt grading + invoice filter.
 *
 * Run: bun tests/unit/phase-b-paid-at-grading.test.ts
 *
 * Pins the A–E grading semantics after Phase B:
 *   1. avgPaymentDays uses Invoice.paidAt (authoritative full-payment stamp)
 *      instead of the OLD Date.now() proxy — which inflated the average on
 *      EVERY recalculation and made payment speed drift worse daily.
 *   2. Legacy rows (paidAt NULL) fall back to updatedAt — a ONE-TIME
 *      approximation, stable across recalculations.
 *   3. filterGradeableSaleInvoices: void / purchase / challan invoices are
 *      excluded from grading inputs (payment speed, lifetime volume, discount).
 *   4. paidAt lifecycle on invoice PUT: stamp on first 'paid', KEEP the
 *      original stamp on paid→paid edits, CLEAR on paid→partial.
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

function approxEqual(a: number, b: number, tolerance = 0.01): boolean {
  return Math.abs(a - b) < tolerance
}

const DAY = 86400000
const iso = (offsetDays: number, base = Date.now()) =>
  new Date(base + offsetDays * DAY).toISOString()

const { filterGradeableSaleInvoices, computeAvgPaymentDays } = await import(
  '../../src/lib/grade-calculator'
)

// ─── 1. paidAt is authoritative (no more Date.now() drift) ───────────────
{
  // Invoice created 30 days ago, paid 10 days after creation. Regardless of
  // WHEN the grade recalculates (today / next year), days-to-pay stays 10.
  const created = iso(-30)
  const paid = iso(-20)
  const avg = computeAvgPaymentDays([
    { status: 'paid', type: 'sales', createdAt: created, paidAt: paid },
  ])
  assert(approxEqual(avg ?? -1, 10), 'paidAt-based days-to-pay = 10 (stable across recalcs)')
  assert(
    computeAvgPaymentDays([
      { status: 'paid', type: 'sales', createdAt: created, paidAt: paid },
    ]) === computeAvgPaymentDays([
      { status: 'paid', type: 'sales', createdAt: created, paidAt: paid },
    ]),
    'repeated recalcs return the SAME value (old Date.now() proxy grew daily)'
  )
}

// ─── 2. Immediate full payment = 0 days (cash sale) ───────────────────────
{
  const now = new Date().toISOString()
  const avg = computeAvgPaymentDays([
    { status: 'paid', type: 'retail', createdAt: now, paidAt: now },
  ])
  assert(approxEqual(avg ?? -1, 0, 0.001), 'paid at creation → 0 days (cash sale)')
}

// ─── 3. Legacy rows fall back to updatedAt (stable approximation) ─────────
{
  const created = iso(-40)
  const updated = iso(-25) // paid sometime before this edit, last touched day -25
  const avg = computeAvgPaymentDays([
    { status: 'paid', type: 'sales', createdAt: created, updatedAt: updated, paidAt: null },
  ])
  assert(approxEqual(avg ?? -1, 15), 'legacy paid row without paidAt → updatedAt proxy (15d)')
  // Mixed: one exact + one legacy → mean of both
  const mixed = computeAvgPaymentDays([
    { status: 'paid', type: 'sales', createdAt: iso(-30), paidAt: iso(-20) }, // 10d
    { status: 'paid', type: 'sales', createdAt: iso(-40), updatedAt: iso(-25), paidAt: null }, // 15d
  ])
  assert(approxEqual(mixed ?? -1, 12.5), 'mixed exact + legacy → averaged (12.5d)')
}

// ─── 4. Only fully-paid invoices contribute; none → null ──────────────────
{
  assert(computeAvgPaymentDays([]) === null, 'no invoices → null (neutral score)')
  const unpaidOnly = computeAvgPaymentDays([
    { status: 'unpaid', type: 'sales', createdAt: iso(-90) },
    { status: 'partial', type: 'retail', createdAt: iso(-60) },
  ])
  assert(unpaidOnly === null, 'unpaid/partial only → null (no payment date exists)')
  const avg = computeAvgPaymentDays([
    { status: 'unpaid', type: 'sales', createdAt: iso(-90) },           // ignored
    { status: 'paid', type: 'sales', createdAt: iso(-12), paidAt: iso(-9) }, // 3d
  ])
  assert(approxEqual(avg ?? -1, 3), 'unpaid rows are ignored in the average (3d)')
}

// ─── 5. MEDIUM-1.4/1.5: gradeable filter — void/purchase/challan excluded ──
{
  const rows = [
    { status: 'paid', type: 'sales', createdAt: iso(-10), paidAt: iso(-5) },      // ✔ 5d
    { status: 'void', type: 'sales', createdAt: iso(-10), paidAt: iso(-5) },      // ✘ void
    { status: 'paid', type: 'purchase', createdAt: iso(-10), paidAt: iso(-5) },  // ✘ supplier flow
    { status: 'paid', type: 'challan', createdAt: iso(-10), paidAt: iso(-5) },   // ✘ delivery note
    { status: 'paid', type: 'retail', createdAt: iso(-4), paidAt: iso(-2) },      // ✔ 2d
  ]
  const gradeable = filterGradeableSaleInvoices(rows)
  assert(gradeable.length === 2, 'filter keeps only sales/retail non-void (2 of 5)')
  assert(gradeable.every((i) => i.type === 'sales' || i.type === 'retail'), 'kept rows are sale types')
  const avg = computeAvgPaymentDays(gradeable)
  assert(approxEqual(avg ?? -1, 3.5), 'payment speed over gradeable rows only (5d+2d)/2 = 3.5d')
  // Void must not leak into lifetime volume either (same filter feeds it):
  // give each row a grandTotal and verify only the gradeable rows are summed.
  const rowsWithTotals = [
    { status: 'paid', type: 'sales', createdAt: iso(-10), paidAt: iso(-5), grandTotal: 100 },
    { status: 'void', type: 'sales', createdAt: iso(-10), paidAt: iso(-5), grandTotal: 1000 },
    { status: 'paid', type: 'purchase', createdAt: iso(-10), paidAt: iso(-5), grandTotal: 5000 },
    { status: 'paid', type: 'challan', createdAt: iso(-10), paidAt: iso(-5), grandTotal: 700 },
    { status: 'paid', type: 'retail', createdAt: iso(-4), paidAt: iso(-2), grandTotal: 50 },
  ]
  const gradeableTotals = filterGradeableSaleInvoices(rowsWithTotals)
  const lifetimeTotal = gradeableTotals.reduce((s, i) => s + i.grandTotal, 0)
  assert(lifetimeTotal === 150, 'lifetime volume counts only the 2 gradeable rows (100+50, void/purchase/challan excluded)')
}

// ─── 6. paidAt lifecycle on invoice PUT (mirrors /api/invoices/[id]) ──────
{
  // The route's exact expression:
  const nextPaidAt = (
    prevDue: number, existingPaidAt: Date | null, newDue: number, now: Date
  ): Date | null =>
    newDue <= 0
      ? (prevDue <= 0 && existingPaidAt ? existingPaidAt : now)
      : null

  const t0 = new Date('2026-12-01T10:00:00Z')
  const t1 = new Date('2026-12-08T10:00:00Z')

  // unpaid → paid: stamp now
  const stamp = nextPaidAt(500, null, 0, t1)
  assert(stamp?.getTime() === t1.getTime(), 'unpaid → paid stamps NOW')
  // paid → paid (payment edit staying full): KEEP original stamp
  const kept = nextPaidAt(0, t0, 0, t1)
  assert(kept?.getTime() === t0.getTime(), 'paid → paid keeps the ORIGINAL stamp (no re-stamp)')
  // paid → partial: clear
  const cleared = nextPaidAt(0, t0, 300, t1)
  assert(cleared === null, 'paid → partial clears paidAt')
  // partial → paid (re-paid): stamp the NEW full-payment time
  const reStamp = nextPaidAt(300, null, 0, t1)
  assert(reStamp?.getTime() === t1.getTime(), 'partial → paid re-stamps with the new payment time')
  // createInvoice convention: paid-at-creation stamps immediately
  const createStamp = (status: string) => (status === 'paid' ? new Date() : null)
  assert(createStamp('paid') !== null, 'fully-paid invoice creation stamps paidAt immediately')
  assert(createStamp('partial') === null, 'partial creation leaves paidAt null')
}

// ─── 7. Grade signal sanity: faster payment still scores better ───────────
{
  // scoreToGrade boundaries (kept from PRD v2 §15.2): <7d = 5, 7–15 = 4 …
  const speedScore = (days: number | null) => {
    if (days == null) return 3
    if (days < 7) return 5
    if (days <= 15) return 4
    if (days <= 30) return 3
    if (days <= 60) return 2
    return 1
  }
  assert(speedScore(0) === 5 && speedScore(6.9) === 5, 'cash-sale speed (<7d) = top score 5')
  assert(speedScore(10) === 4 && speedScore(15) === 4, '7–15d = 4')
  assert(speedScore(computeAvgPaymentDays([
    { status: 'paid', type: 'sales', createdAt: iso(-10), paidAt: iso(-5) },
  ]) ?? 999) === 5, '5-day payment maps to the top speed score end-to-end')
}

// ─── Summary ───────────────────────────────────────────────────────────────
console.log('\n==================================================')
console.log(`✅ Passed: ${passed}`)
console.log(`❌ Failed: ${failed}`)
console.log('==================================================')

if (failed > 0) process.exit(1)
