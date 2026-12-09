/**
 * §TEST: §PHASE-B/HIGH-1.2 + MEDIUM-1.6 — Credit Limit Enforcement.
 *
 * Run: bun tests/unit/phase-b-credit-limit.test.ts
 *
 * Verifies the PURE guard logic shared by:
 *   - invoice creation (credit sales — net exposure = amountDue − overpayment)
 *   - khata debit entries (manual ledger "you gave" entries)
 *   - online COD orders (full grandTotal exposure)
 *   - party PUT/POST creditLimit tri-state preservation (0 ≠ null)
 *
 * The DB-facing routes simply delegate to checkCreditLimitExposure(); these
 * tests pin its contract:
 *   1. creditLimit == null  → NEVER blocks (no limit configured).
 *   2. creditLimit == 0     → blocks ANY positive exposure ("no credit allowed").
 *   3. exposure <= 0       → never blocks (cash sale / overpayment / payment).
 *   4. blocked ⇔ round2(balance + exposure) > round2(limit) — exact boundary
 *      lands ON the limit passes (float-noise safe).
 *   5. Negative balance (supplier payable) grants natural headroom.
 *   6. Override semantics: the ROUTES check body.overrideCreditLimit === true
 *      (verified here as a decision function mirroring the routes).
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

// ─── Import the pure guard (relative path — same convention as other suites) ──
// Using dynamic import so tsconfig path-alias isn't required at runtime.
const { checkCreditLimitExposure, creditLimitErrorMessage } = await import(
  '../../src/lib/credit-limit'
)

// ─── 1. No limit configured → never blocks ────────────────────────────────
{
  const r = checkCreditLimitExposure({ currentBalance: 100000, additionalExposure: 99999, creditLimit: null })
  assert(r.applies === false && r.blocked === false, 'null creditLimit → unlimited → never blocks')
  const r2 = checkCreditLimitExposure({ currentBalance: 100000, additionalExposure: 99999, creditLimit: undefined })
  assert(r2.applies === false && r2.blocked === false, 'undefined creditLimit → unlimited → never blocks')
}

// ─── 2. creditLimit 0 = explicit "no credit allowed" ─────────────────────
{
  const r = checkCreditLimitExposure({ currentBalance: 0, additionalExposure: 1, creditLimit: 0 })
  assert(r.applies === true && r.blocked === true, 'creditLimit 0 blocks any positive exposure (₹1)')
  // −5 + 10 = +5 > 0 → the zero limit is crossed → blocked
  const r2 = checkCreditLimitExposure({ currentBalance: -5, additionalExposure: 10, creditLimit: 0 })
  assert(r2.blocked === true, 'creditLimit 0 blocks an entry that would end POSITIVE (+5)')
  const r3 = checkCreditLimitExposure({ currentBalance: -50, additionalExposure: 10, creditLimit: null })
  assert(r3.blocked === false, 'but the SAME entry with limit null passes (0 vs null distinction)')
  // −50 + 10 = −40 ≤ 0 → still payable, no credit extended → allowed even at limit 0
  const r4 = checkCreditLimitExposure({ currentBalance: -50, additionalExposure: 10, creditLimit: 0 })
  assert(r4.blocked === false && r4.resultingExposure === -40, 'resulting exposure is the signed sum (-40, within zero limit)')
}

// ─── 3. Zero/negative additional exposure never blocks ────────────────────
{
  const r = checkCreditLimitExposure({ currentBalance: 5000, additionalExposure: 0, creditLimit: 5000 })
  assert(r.blocked === false, 'fully-paid sale (exposure 0) never blocks even AT the limit')
  const r2 = checkCreditLimitExposure({ currentBalance: 5000, additionalExposure: -300, creditLimit: 5000 })
  assert(r2.blocked === false, 'negative exposure (payment/overpayment) never blocks')
}

// ─── 4. Boundary: landing exactly ON the limit passes ──────────────────────
{
  const r = checkCreditLimitExposure({ currentBalance: 4000, additionalExposure: 1000, creditLimit: 5000 })
  assert(r.blocked === false, 'balance + exposure == limit exactly → allowed')
  const r2 = checkCreditLimitExposure({ currentBalance: 4000, additionalExposure: 1000.01, creditLimit: 5000 })
  assert(r2.blocked === true, 'one paisa over the limit → blocked')
  // Float-noise safety: 0.1 + 0.2 === 0.30000000000000004 must NOT block at limit 0.3
  const r3 = checkCreditLimitExposure({ currentBalance: 0.1, additionalExposure: 0.2, creditLimit: 0.3 })
  assert(r3.blocked === false, 'float noise (0.1+0.2 vs 0.3) does not spuriously block')
}

// ─── 5. Invoice net-exposure math (Phase-A overpayment convention) ─────────
{
  // Credit sale: grandTotal 2000, paid 500 → due 1500, overpay 0 → exposure 1500
  const grandTotal = 2000, amountPaid = 500
  const amountDue = Math.max(0, grandTotal - amountPaid)
  const overpayment = Math.max(0, amountPaid - grandTotal)
  const netCredit = Math.max(0, amountDue - overpayment)
  assert(netCredit === 1500, 'partial sale: net credit exposure = amountDue (1500)')
  const r = checkCreditLimitExposure({ currentBalance: 1000, additionalExposure: netCredit, creditLimit: 2000 })
  assert(r.blocked === true, 'partial sale pushing exposure to 2500 > limit 2000 → blocked')

  // Overpaid sale: grandTotal 2000, paid 2500 → due 0, overpay 500 → exposure 0
  const amountDue2 = Math.max(0, 2000 - 2500)
  const overpayment2 = Math.max(0, 2500 - 2000)
  const netCredit2 = Math.max(0, amountDue2 - overpayment2)
  const r2 = checkCreditLimitExposure({ currentBalance: 1999.99, additionalExposure: netCredit2, creditLimit: 2000 })
  assert(netCredit2 === 0 && r2.blocked === false, 'overpaid sale extends NO credit — never blocks')
}

// ─── 6. Supplier payable headroom (khata debit settling a payable) ─────────
{
  // Supplier owes: balance −10000, limit 5000. We pay 8000 → −2000 → allowed.
  const r = checkCreditLimitExposure({ currentBalance: -10000, additionalExposure: 8000, creditLimit: 5000 })
  assert(r.blocked === false, 'paying down a supplier payable (−2000 result) passes under limit')
  // Over-paying the supplier into receivable: −10000 + 16000 = +6000 > 5000 → blocked
  const r2 = checkCreditLimitExposure({ currentBalance: -10000, additionalExposure: 16000, creditLimit: 5000 })
  assert(r2.blocked === true, 'supplier advance pushing balance to +6000 > limit 5000 → blocked')
}

// ─── 7. Route override semantics (mirrors the guard used in all 3 routes) ──
{
  // shouldReject mirrors the routes' actual condition: reject when blocked
  // UNLESS the client explicitly forced it with overrideCreditLimit === true.
  const shouldReject = (blocked: boolean, overrideCreditLimit: unknown) =>
    blocked && overrideCreditLimit !== true
  assert(shouldReject(true, true) === false, 'overrideCreditLimit=true lets a blocked sale through')
  assert(shouldReject(true, false) === true, 'override=false keeps the block')
  assert(shouldReject(true, undefined) === true, 'missing override keeps the block')
  assert(shouldReject(true, 'true') === true, 'string "true" does NOT count as override (strict boolean)')
  assert(shouldReject(false, false) === false, 'non-blocked sale passes regardless')
}

// ─── 8. Error message contract (merchant-actionable wording) ──────────────
{
  const r = checkCreditLimitExposure({ currentBalance: 4000, additionalExposure: 1500, creditLimit: 5000 })
  const msg = creditLimitErrorMessage({ partyName: 'Rahim Traders', operation: 'this credit sale' }, r, 1500)
  assert(msg.includes('Rahim Traders'), 'message names the party')
  assert(msg.includes('5,500.00'), 'message shows the resulting exposure (₹5,500.00)')
  assert(msg.includes('5,000.00'), 'message shows the configured limit (₹5,000.00)')
  assert(msg.toLowerCase().includes('credit limit'), 'message says "credit limit"')
}

// ─── 9. MEDIUM-1.6: party-form / PUT payload mapping contract ─────────────
// Mirrors the tri-state mapping now used by /api/parties (POST + PUT) and
// party-form.tsx: undefined → keep (PUT only), null/'' → clear, 0 → keep as 0.
{
  const mapClientCreditLimit = (v: unknown): number | null | undefined => {
    if (v === undefined) return undefined // PUT: column untouched
    if (v === null || v === '') return null // limit cleared
    return Number(v)
  }
  assert(mapClientCreditLimit(0) === 0, 'payload 0 maps to 0 (no longer null!)')
  assert(mapClientCreditLimit('0') === 0, 'payload "0" maps to 0')
  assert(mapClientCreditLimit(null) === null, 'payload null maps to null (cleared)')
  assert(mapClientCreditLimit('') === null, 'payload "" maps to null (cleared)')
  assert(mapClientCreditLimit(undefined) === undefined, 'payload undefined leaves the column untouched')
  assert(mapClientCreditLimit(5000) === 5000, 'payload 5000 maps to 5000')
}

// ─── Summary ───────────────────────────────────────────────────────────────
console.log('\n==================================================')
console.log(`✅ Passed: ${passed}`)
console.log(`❌ Failed: ${failed}`)
console.log('==================================================')

if (failed > 0) process.exit(1)
