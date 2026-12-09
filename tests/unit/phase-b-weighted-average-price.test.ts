/**
 * §TEST: §PHASE-B/HIGH-3.2 — Weighted-Average Purchase Price.
 *
 * Run: bun tests/unit/phase-b-weighted-average-price.test.ts
 *
 * Pins the moving weighted-average cost semantics used by PO Receive and
 * manual Restock (Tally/Vyapar standard):
 *   newAvg = (unitsOnHand × oldAvg + unitsIncoming × newPrice) / (total units)
 *
 * Guards:
 *   - unknown incoming price (0/NaN)  → current average kept
 *   - no existing stock               → incoming price adopted exactly
 *   - loose pool counts in the weight (cut-open bags are not free)
 *   - result rounded to 2dp (Decimal(18,2) column)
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

const { computeWeightedAveragePrice, effectiveBulkUnits } = await import(
  '../../src/lib/stock-engine'
)

// ─── 1. Core blend: 10 bags @ ₹500 + 10 bags @ ₹600 → ₹550 ─────────────────
{
  const avg = computeWeightedAveragePrice({
    currentQty: 10, currentPrice: 500, incomingQty: 10, incomingPrice: 600,
  })
  assert(approxEqual(avg, 550), '10×₹500 + 10×₹600 → ₹550 (perfect blend)')
}

// ─── 2. Asymmetric weights ──────────────────────────────────────────────────
{
  const avg = computeWeightedAveragePrice({
    currentQty: 90, currentPrice: 100, incomingQty: 10, incomingPrice: 200,
  })
  assert(approxEqual(avg, 110), '90×₹100 + 10×₹200 → ₹110 (new price has only 10% weight)')
  const avg2 = computeWeightedAveragePrice({
    currentQty: 1, currentPrice: 100, incomingQty: 100, incomingPrice: 200,
  })
  assert(approxEqual(avg2, 199.01), '1×₹100 + 100×₹200 → ₹199.01 (incoming dominates)')
}

// ─── 3. Sequential receives chain to a true moving average ─────────────────
{
  // Receive 1: empty stock, 10 @ ₹400 → ₹400
  let avg = computeWeightedAveragePrice({
    currentQty: 0, currentPrice: 0, incomingQty: 10, incomingPrice: 400,
  })
  assert(approxEqual(avg, 400), 'first receive on empty stock → ₹400')
  // Receive 2: 10 on hand @ ₹400, +20 @ ₹550 → (4000 + 11000)/30 = 500
  avg = computeWeightedAveragePrice({
    currentQty: 10, currentPrice: avg, incomingQty: 20, incomingPrice: 550,
  })
  assert(approxEqual(avg, 500), 'second receive blends to ₹500 (moving average chains)')
  // Receive 3: 30 on hand @ ₹500, +30 @ ₹600 → (15000 + 18000)/60 = 550
  avg = computeWeightedAveragePrice({
    currentQty: 30, currentPrice: avg, incomingQty: 30, incomingPrice: 600,
  })
  assert(approxEqual(avg, 550), 'third receive chains to ₹550 (no price jumps)')
}

// ─── 4. Guards ──────────────────────────────────────────────────────────────
{
  // Unknown new price → keep current average (do not zero the cost basis)
  const keep = computeWeightedAveragePrice({
    currentQty: 10, currentPrice: 500, incomingQty: 5, incomingPrice: 0,
  })
  assert(approxEqual(keep, 500), 'incoming price 0 (unknown) → keeps ₹500')
  const nanKeep = computeWeightedAveragePrice({
    currentQty: 10, currentPrice: 500, incomingQty: 5, incomingPrice: NaN,
  })
  assert(approxEqual(nanKeep, 500), 'NaN incoming price → keeps ₹500')
  // No existing stock → adopt incoming price exactly
  const adopt = computeWeightedAveragePrice({
    currentQty: 0, currentPrice: 999, incomingQty: 7, incomingPrice: 420,
  })
  assert(approxEqual(adopt, 420), 'empty stock → adopts incoming ₹420 exactly')
  // Nothing incoming → unchanged
  const none = computeWeightedAveragePrice({
    currentQty: 10, currentPrice: 500, incomingQty: 0, incomingPrice: 600,
  })
  assert(approxEqual(none, 500), 'zero incoming qty → unchanged ₹500')
  // Negative current stock (legacy drift) → adopt incoming, not a negative blend
  const neg = computeWeightedAveragePrice({
    currentQty: -5, currentPrice: 100, incomingQty: 10, incomingPrice: 300,
  })
  assert(approxEqual(neg, 300), 'negative on-hand (data drift) → adopts incoming ₹300')
}

// ─── 5. Rounding to 2dp (Decimal(18,2) never re-rounds) ─────────────────────
{
  const avg = computeWeightedAveragePrice({
    currentQty: 3, currentPrice: 100, incomingQty: 3, incomingPrice: 100.005,
  })
  assert(avg === 100.0 || avg === 100.01, `2dp-rounded result (got ${avg})`)
  const avg2 = computeWeightedAveragePrice({
    currentQty: 7, currentPrice: 33.333, incomingQty: 3, incomingPrice: 33.337,
  })
  assert(Number.isInteger(avg2 * 100), `result is exactly 2dp (got ${avg2})`)
}

// ─── 6. effectiveBulkUnits: loose pool counts in the weight ────────────────
{
  // 10 bags bulk + 25kg loose (1 bag worth, factor 25) → 11 bulk-equivalent
  const units = effectiveBulkUnits({ stock: 10, looseStock: 25, retailEnabled: true, conversionFactor: 25 })
  assert(approxEqual(units, 11), '10 bags + 25kg loose (f=25) → 11 bulk-equivalent units')
  // Retail disabled → loose pool is NOT counted (different pricing dimension)
  const units2 = effectiveBulkUnits({ stock: 10, looseStock: 25, retailEnabled: false, conversionFactor: 25 })
  assert(approxEqual(units2, 10), 'retail disabled → loose ignored (10 units)')
  // Non-retail product has no loose pool at all
  const units3 = effectiveBulkUnits({ stock: 5, looseStock: 0, conversionFactor: null })
  assert(approxEqual(units3, 5), 'no conversion factor → bulk stock only (5 units)')
  // The blended average USES the effective units (route mirrors this):
  const blended = computeWeightedAveragePrice({
    currentQty: effectiveBulkUnits({ stock: 10, looseStock: 25, retailEnabled: true, conversionFactor: 25 }),
    currentPrice: 500,
    incomingQty: 11,
    incomingPrice: 610,
  })
  assert(approxEqual(blended, 555), '11×₹500 + 11×₹610 → ₹555 (loose pool weighted)')
}

// ─── 7. PO receive route mirroring (same math the route performs) ───────────
{
  // Product: 4 bags @ ₹1000 purchasePrice; PO item: 6 units @ ₹1500
  const product = { stock: 4, looseStock: 0, retailEnabled: false, purchasePrice: { toNumber: () => 1000 } }
  const poItem = { quantity: 6, unitPrice: { toNumber: () => 1500 } }
  const newAvg = computeWeightedAveragePrice({
    currentQty: effectiveBulkUnits(product as any),
    currentPrice: product.purchasePrice.toNumber(),
    incomingQty: poItem.quantity,
    incomingPrice: poItem.unitPrice.toNumber(),
  })
  assert(approxEqual(newAvg, 1300), 'PO receive: 4×₹1000 + 6×₹1500 → ₹1300 (profit margin now real)')
}

// ─── Summary ───────────────────────────────────────────────────────────────
console.log('\n==================================================')
console.log(`✅ Passed: ${passed}`)
console.log(`❌ Failed: ${failed}`)
console.log('==================================================')

if (failed > 0) process.exit(1)
