// PRD Part 11 §3-4: Fractional Deduction Engine
// Auto bulk-to-loose conversion + edge-case overflow validation

export interface ProductStock {
  stock: number // bulk stock (bags)
  looseStock: number // loose stock (kg)
  conversionFactor: number | null // 1 bag = 25 kg
  retailUnit: string | null
}

interface StockResult {
  bulkStock: number
  looseStock: number
  bagsCut: number // how many bags were cut open
}

/**
 * Process a loose/retail sale — auto-converts bulk to loose if needed.
 * PRD Part 11 §3.1: If loose stock is 0, automatically cut 1 bag from bulk.
 * PRD Part 11 §3.2: Sequential subtraction — only cut when loose runs out.
 * O(1) implementation using modular arithmetic instead of while loop.
 */
export function processLooseSale(product: ProductStock, qtyRequested: number): StockResult {
  const factor = product.conversionFactor || 1
  let bulkStock = product.stock
  let looseStock = product.looseStock
  let bagsCut = 0

  // First, use loose stock
  if (looseStock >= qtyRequested) {
    looseStock -= qtyRequested
  } else {
    const remaining = qtyRequested - looseStock
    looseStock = 0

    // If still need more, cut bags from bulk (PRD Part 11 §3.1)
    // Calculate bags needed: ceil(remaining / factor)
    const bagsNeeded = Math.ceil(remaining / factor)
    bagsCut = Math.min(bulkStock, bagsNeeded)
    bulkStock -= bagsCut

    // The cut bags add to looseStock, then we subtract the remaining
    looseStock += bagsCut * factor
    looseStock -= remaining

    // If we cut all available bags but still need more, looseStock goes negative
    // This indicates insufficient total stock — clamp to 0 (no negative stock)
    if (looseStock < 0) {
      looseStock = 0
    }
  }

  return { bulkStock, looseStock, bagsCut }
}

/**
 * PRD Part 11 §4.1: Loose Overflow Rule
 * If loose stock >= conversion factor, auto-convert back to bulk.
 * E.g., 26 kg with factor 25 → 1 bag + 1 kg loose
 * O(1) implementation using modular arithmetic instead of while loop.
 */
export function normalizeStock(product: ProductStock): StockResult {
  const factor = product.conversionFactor || 1
  let bulkStock = product.stock
  let looseStock = product.looseStock

  // Convert full bags from loose to bulk using division
  if (factor > 0 && looseStock >= factor) {
    const fullBags = Math.floor(looseStock / factor)
    bulkStock += fullBags
    looseStock = looseStock % factor
  }

  return { bulkStock, looseStock, bagsCut: 0 }
}

/**
 * Get total stock in sub-units (for display)
 * E.g., 14 bags × 25 kg + 23 kg = 373 kg total
 */
export function getTotalInSubUnits(product: ProductStock): number {
  const factor = product.conversionFactor || 1
  return product.stock * factor + product.looseStock
}

/**
 * Check if enough stock for a loose sale
 */
export function hasEnoughLooseStock(product: ProductStock, qty: number): boolean {
  const total = getTotalInSubUnits(product)
  return total >= qty
}

// ─────────────────────────────────────────────────────────────────────────────
// §PHASE-B/HIGH-3.2: Weighted-Average Purchase Price
//
// PROBLEM: restocks at a NEW price used to leave Product.purchasePrice at the
// old value (or PO receive overwrote it wholesale), so Reports P&L and the
// invoice COGS snapshot silently used stale cost — profit margin drifted
// every time supplier prices changed.
//
// FIX (Tally/Vyapar standard moving-weighted-average):
//   newAvg = (unitsOnHand × oldAvg + unitsIncoming × newPrice) / (unitsOnHand + unitsIncoming)
//
// Guarded degenerate cases:
//   - unknown incoming price (<= 0 / NaN)  → keep the current average
//   - no existing stock (unitsOnHand <= 0) → adopt the incoming price exactly
//   - no incoming units (<= 0)              → keep the current average
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Total bulk-EQUIVALENT units on hand — bulk stock plus the loose pool
 * expressed in bulk units via the conversion factor (loose kg / 25 = bags).
 * Used as the valuation weight so cut-open bags are not free in the average.
 */
export function effectiveBulkUnits(product: {
  stock: number
  looseStock?: number | null
  retailEnabled?: boolean | null
  conversionFactor?: number | null
}): number {
  const loose = product.looseStock ?? 0
  const factor =
    product.retailEnabled && product.conversionFactor && product.conversionFactor > 0
      ? product.conversionFactor
      : 0
  return product.stock + (factor > 0 ? loose / factor : 0)
}

export interface WeightedAveragePriceInput {
  /** Bulk-equivalent units currently on hand (see effectiveBulkUnits). */
  currentQty: number
  /** Current weighted-average purchase price per bulk unit. */
  currentPrice: number
  /** Incoming units at the new price. */
  incomingQty: number
  /** Per-unit price of the incoming goods. */
  incomingPrice: number
}

/**
 * Pure moving weighted-average — no DB access, unit-tested. Result is rounded
 * to 2dp (Product.purchasePrice is Decimal(18,2)) so the DB never re-rounds.
 */
export function computeWeightedAveragePrice(input: WeightedAveragePriceInput): number {
  const { currentQty, currentPrice, incomingQty, incomingPrice } = input
  const safeCurrentPrice = Number.isFinite(currentPrice) ? currentPrice : 0
  const safeIncomingPrice = Number.isFinite(incomingPrice) ? incomingPrice : 0
  const safeCurrentQty = Number.isFinite(currentQty) ? currentQty : 0
  const safeIncomingQty = Number.isFinite(incomingQty) ? incomingQty : 0

  // Unknown new price → the incoming goods carry no pricing signal: keep the
  // current average (do NOT zero out the product's cost basis).
  if (safeIncomingPrice <= 0) {
    return round2(safeCurrentPrice)
  }
  // No existing inventory to blend with → the incoming price IS the cost.
  if (safeCurrentQty <= 0) {
    return round2(safeIncomingPrice)
  }
  // Nothing incoming → average unchanged.
  if (safeIncomingQty <= 0) {
    return round2(safeCurrentPrice)
  }

  const blended =
    (safeCurrentQty * safeCurrentPrice + safeIncomingQty * safeIncomingPrice) /
    (safeCurrentQty + safeIncomingQty)
  return round2(blended)
}

function round2(v: number): number {
  return Math.round(v * 100) / 100
}
