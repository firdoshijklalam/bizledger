// BizLedger — §PHASE-B/HIGH-1.2: Credit Limit Enforcement (Vyapar/Khata standard)
//
// Single source of truth for the credit-limit guard shared by:
//   - src/lib/invoice-service.ts        (credit SALE invoices — party.balance + net credit)
//   - src/app/api/transactions/route.ts (khata DEBIT entries — party.balance + amount)
//   - src/app/api/customer-orders/[id]/status/route.ts (online COD orders)
//
// §CONVENTION (matches Phase A signed-balance convention):
//   +ve party balance = party owes US (receivable / credit extended)
//   −ve party balance  = WE owe the party (payable)
//   creditLimit        = maximum receivable exposure we allow on the party.
//
// §CREDIT-LIMIT SEMANTICS (Vyapar/Khata behaviour):
//   creditLimit == null → NO limit configured → enforcement never blocks.
//   creditLimit == 0    → explicit "no credit allowed" — ANY credit extension
//                         is blocked (MEDIUM-1.6 made 0 indistinguishable from
//                         null by coercing 0 → null on PUT/POST; that silently
//                         turned "no credit" into "unlimited credit").
//   creditLimit > 0     → blocked when resulting exposure would exceed it.
//
// §NET-EXPOSURE (Phase-A-aware): an invoice that over-pays (amountPaid >
// grandTotal) EXTENDS NO credit — the excess is an advance we owe back, so the
// additional exposure is `amountDue − overpayment`, floored at 0. Callers that
// only add exposure (khata debit) pass the plain amount.
//
// §FLOAT-SAFETY: money is 2-decimal; compare rounded values so 0.005 float
// noise never produces a spurious block/pass on the boundary.

import { round2 } from '@/lib/numeric'

export interface CreditLimitCheckInput {
  /** Party's CURRENT balance (+ve = they owe us). */
  currentBalance: number
  /** How much MORE receivable exposure this operation would add (≥ 0 to matter). */
  additionalExposure: number
  /** Configured credit limit. null/undefined = no limit (never blocks). */
  creditLimit: number | null | undefined
}

export interface CreditLimitCheckResult {
  /** true when a limit is configured AND this operation adds exposure. */
  applies: boolean
  /** true when the operation must be REJECTED (limit would be exceeded). */
  blocked: boolean
  /** creditLimit when it applies, else null. */
  creditLimit: number | null
  /** currentBalance + additionalExposure (rounded, 2dp). */
  resultingExposure: number
}

/**
 * Pure credit-limit guard — no DB access, fully unit-testable.
 *
 * Rules:
 *   1. creditLimit == null/undefined → never blocked (no limit configured).
 *   2. additionalExposure <= 0 → never blocked (nothing new is owed; paying
 *      down a balance or a fully-cash sale never trips the limit).
 *   3. Otherwise blocked ⇔ round2(currentBalance + additionalExposure) >
 *      round2(creditLimit). A negative current balance (payable) naturally
 *      grants headroom — e.g. supplier at −10,000 paying 8,000 (limit 5,000)
 *      lands at −2,000 → allowed.
 */
export function checkCreditLimitExposure(input: CreditLimitCheckInput): CreditLimitCheckResult {
  const limit = input.creditLimit == null ? null : round2(Number(input.creditLimit))
  const exposure = round2(input.additionalExposure)
  const currentBalanceRounded = round2(input.currentBalance) // §FLOAT-SAFETY: round currentBalance before adding
  const resulting = round2(currentBalanceRounded + exposure)

  if (limit == null || !Number.isFinite(limit)) {
    return { applies: false, blocked: false, creditLimit: null, resultingExposure: resulting }
  }
  if (exposure <= 0) {
    return { applies: true, blocked: false, creditLimit: limit, resultingExposure: resulting }
  }
  return {
    applies: true,
    blocked: resulting > limit,
    creditLimit: limit,
    resultingExposure: resulting,
  }
}

/** Format a rupee amount for the rejection message (no ₹ symbol — callers add it). */
export function formatCreditAmount(v: number): string {
  return v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

/**
 * Build the human-readable rejection message (shared wording across routes).
 * `context` names what was blocked, e.g. `"Rahim's credit sale"` / `khata debit`.
 */
export function creditLimitErrorMessage(
  ctx: { partyName: string; operation: string },
  check: CreditLimitCheckResult,
  additionalExposure: number,
): string {
  return (
    `Credit limit exceeded for ${ctx.partyName} — ${ctx.operation} would raise their balance to ` +
    `₹${formatCreditAmount(check.resultingExposure)}, above the ₹${formatCreditAmount(check.creditLimit ?? 0)} limit ` +
    `(adding ₹${formatCreditAmount(additionalExposure)}). Reduce the due amount, take a payment first, ` +
    `or raise the credit limit on the party profile.`
  )
}
