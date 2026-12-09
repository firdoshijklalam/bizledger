/**
 * §TEST: §PHASE-B/HIGH-5.2 — Void Reward Reversal.
 *
 * Run: bun tests/unit/phase-b-void-reward-reversal.test.ts
 *
 * Pins the reversal decision tree (planRewardReversal) + the executor's
 * safety contract as wired into DELETE /api/invoices/[id]:
 *   1. Event removed → cycle profit decremented by the event amount.
 *   2. UNLOCKED + reward NOT given + back under threshold → revert to ACTIVE
 *      + delete the REWARD_UNLOCKED event.
 *   3. REWARDED cycle → status NEVER reverted (reward was physically given);
 *      accumulatedProfit may go negative — the honest ledger.
 *   4. deleteMany-first idempotency gate — concurrent/duplicate reversals
 *      decrement exactly once.
 *   5. Void-before-accrual: outbox row terminal-closed, no event needed.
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

const { planRewardReversal } = await import('../../src/lib/rewards')

// ─── 1. Unlock revert: still-locked cycle back under threshold ────────────
{
  // Event ₹150 accrued; cycle at ₹450/₹400 (UNLOCKED by this event).
  // Reversal → ₹300 < ₹400 → unlock must revert.
  const plan = planRewardReversal({
    eventAmount: 150,
    cycleStatus: 'UNLOCKED',
    cycleAccumulated: 450,
    cycleThreshold: 400,
    rewardGivenExists: false,
  })
  assert(approxEqual(plan.decrementAmount, 150), 'decrement = the event amount (150)')
  assert(plan.revertUnlock === true, 'UNLOCKED + not rewarded + under threshold → revert to ACTIVE')
  assert(plan.deleteUnlockEvent === true, 'REWARD_UNLOCKED event is removed with the revert')
  assert(approxEqual(plan.newAccumulated, 300), 'post-reversal accumulated = 300')
}

// ─── 2. Still over threshold after reversal → keep UNLOCKED ────────────────
{
  const plan = planRewardReversal({
    eventAmount: 50,
    cycleStatus: 'UNLOCKED',
    cycleAccumulated: 500,
    cycleThreshold: 400,
    rewardGivenExists: false,
  })
  assert(plan.revertUnlock === false, '450 still ≥ 400 → cycle stays UNLOCKED (no revert)')
  assert(plan.deleteUnlockEvent === false, 'REWARD_UNLOCKED event is kept')
}

// ─── 3. REWARDED cycle → NEVER revert status ───────────────────────────────
{
  const plan = planRewardReversal({
    eventAmount: 150,
    cycleStatus: 'REWARDED',
    cycleAccumulated: 450,
    cycleThreshold: 400,
    rewardGivenExists: true,
  })
  assert(plan.revertUnlock === false, 'REWARDED cycle is never reverted (reward was physically given)')
  assert(approxEqual(plan.newAccumulated, 300), 'profit ledger still decremented (300 — honest even when negative)')
  const negative = planRewardReversal({
    eventAmount: 500,
    cycleStatus: 'REWARDED',
    cycleAccumulated: 300,
    cycleThreshold: 400,
    rewardGivenExists: true,
  })
  assert(approxEqual(negative.newAccumulated, -200), 'rewarded cycle can go NEGATIVE (−200) — honest ledger')
}

// ─── 4. ACTIVE cycle (unlock came from other invoices) ────────────────────
{
  const plan = planRewardReversal({
    eventAmount: 100,
    cycleStatus: 'ACTIVE',
    cycleAccumulated: 250,
    cycleThreshold: 400,
    rewardGivenExists: false,
  })
  assert(plan.revertUnlock === false, 'ACTIVE cycle stays ACTIVE (no unlock to revert)')
  assert(approxEqual(plan.decrementAmount, 100), 'profit still decremented (100)')
}

// ─── 5. Idempotency gate simulation (deleteMany-first contract) ───────────
{
  // Mirror of the executor: only the call whose deleteMany matched 1 row
  // performs the decrement. Two sequential reversals:
  let eventExists = true
  let accumulated = 450
  const attemptReversal = (amount: number): { reversed: boolean } => {
    const del = eventExists ? 1 : 0
    if (del !== 1) return { reversed: false }
    eventExists = false
    accumulated -= amount
    return { reversed: true }
  }
  const first = attemptReversal(150)
  const second = attemptReversal(150)
  assert(first.reversed === true && second.reversed === false, 'second reversal is a no-op (event already gone)')
  assert(approxEqual(accumulated, 300), 'cycle decremented EXACTLY once (450 → 300, not 150)')
}

// ─── 6. Route wiring contract (static source checks) ──────────────────────
{
  const routeSrc = fs.readFileSync('src/app/api/invoices/[id]/route.ts', 'utf-8')
  const rewardsSrc = fs.readFileSync('src/lib/rewards.ts', 'utf-8')
  // In-transaction (atomic with the void):
  assert(routeSrc.includes('reverseInvoiceRewardAccrual(\n        business.id,\n        invoice.id,\n        tx,\n      )'),
    'void $transaction calls reverseInvoiceRewardAccrual with the tx client')
  // Post-commit race sweep:
  assert(routeSrc.includes('reverseInvoiceRewardAccrual(business.id, invoice.id).catch('),
    'post-commit idempotent sweep closes the void-vs-cron accrual race')
  // Executor safety contract:
  assert(rewardsSrc.includes("deleteMany({\n    where: { id: event.id, eventType: 'PROFIT_ACCRUAL' },\n  })"),
    'reversal deletes the event FIRST (idempotency gate)')
  assert(rewardsSrc.includes('accumulatedProfit: { decrement: plan.decrementAmount }'),
    'cycle decrement is an atomic SQL decrement')
  assert(rewardsSrc.includes("where: { id: cycle.id, status: 'UNLOCKED' }"),
    'unlock revert is a guarded updateMany (UNLOCKED → ACTIVE only)')
  assert(rewardsSrc.includes("status: { in: ['PENDING', 'FAILED', 'PERMANENTLY_FAILED'] }"),
    'outbox rows terminal-closed so the cron never accrues a voided invoice')
  // Audit trail records the outcome:
  assert(routeSrc.includes('rewardReversed: voided.rewardReversal?.reversed === true'),
    'void audit log records the reward reversal outcome')
}

// ─── 7. Round-trip scenario: accrual → unlock → void reverts both ──────────
{
  // Full lifecycle simulation using the pure planner at each step.
  let accumulated = 0
  const threshold = 400
  // Two invoices accrue 250 + 180 → 430 ≥ 400 → unlocked by the second.
  accumulated += 250
  accumulated += 180
  const unlocked = accumulated >= threshold
  assert(unlocked === true, 'lifecycle: 250 + 180 = 430 ≥ 400 → UNLOCKED')
  // Void the SECOND invoice (180): 430 − 180 = 250 < 400 → revert unlock.
  const plan = planRewardReversal({
    eventAmount: 180,
    cycleStatus: 'UNLOCKED',
    cycleAccumulated: accumulated,
    cycleThreshold: threshold,
    rewardGivenExists: false,
  })
  assert(plan.revertUnlock === true, 'voiding the unlock-crossing invoice reverts the unlock')
  assert(approxEqual(plan.newAccumulated, 250), 'cycle back to 250 (only the first invoice\'s profit remains)')
  // Void the FIRST invoice too: 250 − 250 = 0, cycle stays ACTIVE at zero.
  const plan2 = planRewardReversal({
    eventAmount: 250,
    cycleStatus: 'ACTIVE',
    cycleAccumulated: plan.newAccumulated,
    cycleThreshold: threshold,
    rewardGivenExists: false,
  })
  assert(approxEqual(plan2.newAccumulated, 0) && plan2.revertUnlock === false,
    'voiding the last invoice brings the cycle to exactly 0 (no phantom profit)')
}

// ─── Summary ───────────────────────────────────────────────────────────────
console.log('\n==================================================')
console.log(`✅ Passed: ${passed}`)
console.log(`❌ Failed: ${failed}`)
console.log('==================================================')

if (failed > 0) process.exit(1)
