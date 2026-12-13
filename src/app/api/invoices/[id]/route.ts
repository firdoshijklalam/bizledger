import { NextRequest, NextResponse } from 'next/server'
import { db, getCurrentBusiness } from '@/lib/db'
import { recalculatePartyGrade } from '@/lib/grade-calculator'
import { apiError } from '@/lib/api-error'
import { logAudit, AUDIT_ACTIONS, ENTITY_TYPES } from '@/lib/audit'
import { requireRole } from '@/lib/auth/session'
import { serializeDecimals } from '@/lib/decimal-serializer'
import { normalizeStock } from '@/lib/stock-engine'
import { reverseInvoiceRewardAccrual } from '@/lib/rewards'

// GET /api/invoices/[id]
// Security: verifies the invoice belongs to the current business.
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const business = await getCurrentBusiness()
  if (!business) return NextResponse.json({ error: 'No business' }, { status: 400 })

  try {
    const invoice = await db.invoice.findFirst({
      where: { id, businessId: business.id },
      include: { party: true, items: { include: { product: true } } },
    })
    if (!invoice) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    return NextResponse.json(serializeDecimals(invoice))
  } catch (e: any) {
    // Fallback: try without product relation on items (may not exist in Neon yet)
    try {
      const invoice = await db.invoice.findFirst({
        where: { id, businessId: business.id },
        include: { party: true, items: true },
      })
      if (!invoice) return NextResponse.json({ error: 'Not found' }, { status: 404 })
      return NextResponse.json(serializeDecimals(invoice))
    } catch (e2: any) {
      // Last resort: invoice without relations
      try {
        const invoice = await db.invoice.findFirst({ where: { id, businessId: business.id } })
        if (!invoice) return NextResponse.json({ error: 'Not found' }, { status: 404 })
        return NextResponse.json(serializeDecimals({ ...invoice, party: null, items: [] }))
      } catch (e3: any) {
        return apiError(e3, "Database error")
      }
    }
  }
}

// PUT /api/invoices/[id]
// Updates an invoice. Used by History module for:
//   - Status update (e.g., mark "Pick Up Later" → "Handed Over" via deliveryStatus)
//   - Payment mode / amountPaid adjustments
// Body: partial Invoice fields (deliveryStatus, paymentMode, amountPaid, amountDue, status, notes, collectedByName, collectedByRole, paidToName, paidToRole)
//
// §PHASE-A/HIGH-1.1 + HIGH-2.2: When amountPaid changes, the party balance and
// the invoice-linked Transaction rows (cash portion / credit portion, incl.
// SalePad Khata ledger entries) are re-synced in the SAME prisma.$transaction
// as the invoice update — previously the invoice was updated alone, silently
// drifting the party's balance and the ledger out of sync. Overpayment
// (amountPaid > grandTotal) is recorded as an ADVANCE on the party's balance
// instead of being silently lost.
export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const business = await getCurrentBusiness()
  if (!business) return NextResponse.json({ error: 'No business' }, { status: 400 })

  try {
    const body = await req.json()

    // Verify ownership
    const existing = await db.invoice.findFirst({ where: { id, businessId: business.id } })
    if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    // Whitelist updatable fields
    const updateData: Record<string, unknown> = {}
    const allowed = ['deliveryStatus', 'paymentMode', 'amountPaid', 'amountDue', 'status', 'notes', 'collectedByName', 'collectedByRole', 'paidToName', 'paidToRole']
    for (const k of allowed) {
      if (k in body) updateData[k] = body[k]
    }

    const isFinancialEdit = 'amountPaid' in updateData || 'amountDue' in updateData

    // §PHASE-A/VOID-GUARD: a voided invoice has already been fully
    // contra-reversed (stock, balance, reversal transaction). Editing its
    // payment fields would corrupt the reversed state — reject.
    if (existing.status === 'void' && isFinancialEdit) {
      return NextResponse.json({ error: 'Cannot change payment fields of a voided invoice' }, { status: 400 })
    }

    if (isFinancialEdit) {
      const paid = Number(updateData.amountPaid ?? existing.amountPaid)
      if (!Number.isFinite(paid) || paid < 0) {
        return NextResponse.json({ error: 'Invalid amountPaid: must be a non-negative number' }, { status: 400 })
      }
      const total = existing.grandTotal.toNumber()
      // §HIGH-2.2: overpayment is NOT lost — amountDue floors at 0 and the
      // excess lands on the party balance as advance (sync below).
      const due = Math.max(0, total - paid)
      updateData.amountPaid = paid
      updateData.amountDue = due
      updateData.status = due <= 0 ? 'paid' : paid > 0 ? 'partial' : 'unpaid'
      // §PHASE-B/HIGH-1.3: paidAt lifecycle —
      //   unpaid/partial → paid : stamp NOW (first full payment);
      //   paid → paid          : KEEP the original stamp (payment edits that
      //                          stay fully paid must not re-stamp);
      //   paid → partial/unpaid: CLEAR (the invoice no longer qualifies for
      //                          payment-speed grading while not fully paid).
      const prevDue = existing.amountDue.toNumber()
      updateData.paidAt =
        due <= 0
          ? (prevDue <= 0 && existing.paidAt ? existing.paidAt : new Date())
          : null
    }

    // Non-financial edits (deliveryStatus, notes, …) — plain update.
    if (!isFinancialEdit) {
      const updated = await db.invoice.update({
        where: { id },
        data: updateData,
        include: { party: true, items: true },
      })
      return NextResponse.json(serializeDecimals(updated))
    }

    // ── Financial edit: sync side-effects ATOMICALLY with the invoice row ──
    const isPurchase = existing.type === 'purchase'
    const total = existing.grandTotal.toNumber()
    const oldPaid = existing.amountPaid.toNumber()
    const oldDue = existing.amountDue.toNumber()
    const newPaid = Number(updateData.amountPaid)
    const newDue = Number(updateData.amountDue)

    // §BALANCE-SIGN (mirrors createInvoice): sales → customer owes (receivable, +);
    // purchases → we owe the supplier (payable, −). Advance is the opposite sign.
    const oldOverpay = Math.max(0, oldPaid - total)
    const newOverpay = Math.max(0, newPaid - total)
    const balanceDelta = isPurchase
      ? (newOverpay - oldOverpay) - (newDue - oldDue)
      : (newDue - oldDue) - (newOverpay - oldOverpay)

    const updated = await db.$transaction(async (tx) => {
      // 1. Party balance — atomic signed increment (never read-then-write).
      if (existing.partyId && balanceDelta !== 0) {
        await tx.party.updateMany({
          where: { id: existing.partyId, businessId: business.id },
          data: { balance: { increment: balanceDelta } },
        })
      }

      // 2. Invoice-linked transactions — keep cash/credit portions in sync.
      //    Convention (from createInvoice): cash-portion subtype +
      //    credit-portion subtype; SalePad ledger rows (category 'Cash Sale' /
      //    'Credit Sale', no transactionSubtype) mirror the same amounts.
      const linked = await tx.transaction.findMany({ where: { invoiceId: existing.id } })
      const cashSubtype = isPurchase ? 'purchase_inventory_cash' : 'sale_invoice'
      const creditSubtype = isPurchase ? 'purchase_inventory_credit' : 'credit_sale'
      const cashTx = linked.find((t) => t.transactionSubtype === cashSubtype)
      const creditTx = linked.find((t) => t.transactionSubtype === creditSubtype)

      if (newPaid > 0) {
        if (cashTx) {
          if (cashTx.amount.toNumber() !== newPaid) {
            await tx.transaction.update({ where: { id: cashTx.id }, data: { amount: newPaid } })
          }
        } else {
          await tx.transaction.create({
            data: {
              businessId: business.id, partyId: existing.partyId ?? null,
              type: isPurchase ? 'debit' : 'sale', amount: newPaid,
              description: `Invoice ${existing.invoiceNumber} (cash portion)`,
              category: isPurchase ? 'Purchase' : 'Sale', invoiceId: existing.id,
              transactionSubtype: cashSubtype, source: 'invoice',
            },
          })
        }
      } else if (cashTx) {
        await tx.transaction.delete({ where: { id: cashTx.id } })
      }

      if (newDue > 0) {
        if (creditTx) {
          if (creditTx.amount.toNumber() !== newDue) {
            await tx.transaction.update({ where: { id: creditTx.id }, data: { amount: newDue } })
          }
        } else {
          await tx.transaction.create({
            data: {
              businessId: business.id, partyId: existing.partyId ?? null,
              type: isPurchase ? 'debit' : 'sale', amount: newDue,
              description: `Invoice ${existing.invoiceNumber} (credit portion)`,
              category: isPurchase ? 'Purchase' : 'Sale', invoiceId: existing.id,
              transactionSubtype: creditSubtype, source: 'invoice',
            },
          })
        }
      } else if (creditTx) {
        await tx.transaction.delete({ where: { id: creditTx.id } })
      }

      // 2b. SalePad Khata ledger rows (if this invoice was created in SalePad
      // mode) — same numbers, kept in sync so the ledger shows the edited
      // paid/due amounts.
      const salePadCash = linked.find((t) => !t.transactionSubtype && t.category === 'Cash Sale')
      const salePadCredit = linked.find((t) => !t.transactionSubtype && t.category === 'Credit Sale')
      if (salePadCash) {
        if (newPaid > 0) {
          if (salePadCash.amount.toNumber() !== newPaid) {
            await tx.transaction.update({ where: { id: salePadCash.id }, data: { amount: newPaid } })
          }
        } else {
          await tx.transaction.delete({ where: { id: salePadCash.id } })
        }
      }
      if (salePadCredit) {
        if (newDue > 0) {
          if (salePadCredit.amount.toNumber() !== newDue) {
            await tx.transaction.update({ where: { id: salePadCredit.id }, data: { amount: newDue } })
          }
        } else {
          await tx.transaction.delete({ where: { id: salePadCredit.id } })
        }
      }

      // 3. Invoice row — LAST, inside the same transaction.
      return tx.invoice.update({
        where: { id },
        data: updateData,
        include: { party: true, items: true },
      })
    })

    return NextResponse.json(serializeDecimals(updated))
  } catch (e: any) {
    return apiError(e, "Update failed")
  }
}

// DELETE /api/invoices/[id]
// VOID/CANCEL an invoice with FULL atomic stock + balance + transaction reversal.
//
// §RBAC: Requires OWNER or ADMIN — voiding an invoice reverses stock, party
// balance, and creates a reversal transaction. STAFF must not be able to void
// invoices (cashiers could otherwise hide theft by voiding sales).
//
// §ATOMIC: All reversal operations (stock restore, party balance reversal,
// reversal transaction, invoice status) happen inside a single $transaction.
// If ANY step fails, ALL changes are rolled back — no inconsistent state.
//
// §STOCK-RESTORATION: For retail (loose) sales, only looseStock is restored
// (bulk stock was NOT decremented for a loose sale, so we don't touch it).
// For bulk sales, stock is incremented. This prevents phantom bulk stock
// creation when voiding a retail sale.
//
// §BALANCE-REVERSAL: The party balance is reversed by `amountDue` (the unpaid
// portion that was added at invoice creation). This correctly handles:
//   - Credit sale (amountDue = grandTotal): full reversal
//   - Partial cash (amountDue < grandTotal): only the due portion reversed
//   - Full cash (amountDue = 0): no balance change (was never owed)
//
// §PHASE-B/HIGH-5.2: the invoice's CustomerRewardEvent (PROFIT_ACCRUAL) is
// reversed INSIDE the same $transaction (event removed + cycle profit
// decremented + unlock reverted when safe + outbox row terminal-closed),
// and a post-commit idempotent sweep closes the void-vs-cron accrual race.
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  // §RBAC: Require OWNER or ADMIN before performing any reversal logic.
  const roleCheck = await requireRole(['OWNER', 'ADMIN'])
  if (roleCheck instanceof NextResponse) return roleCheck

  const { id } = await params
  const business = await getCurrentBusiness()
  if (!business) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

  try {
    const invoice = await db.invoice.findFirst({
      where: { id, businessId: business.id },
      include: { items: { include: { product: true } }, party: true },
    })
    if (!invoice) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    if (invoice.status === 'void') {
      return NextResponse.json({ error: 'Already voided' }, { status: 400 })
    }

    const isPurchaseInvoice = invoice.type === 'purchase'
    const amountDue = invoice.amountDue.toNumber()
    // §PHASE-A/CRITICAL-2.1 + HIGH-2.2 (symmetry with createInvoice):
    //   SALE:     creation added (amountDue − overpayment) → void subtracts it
    //   PURCHASE: creation added (overpayment − amountDue) → void subtracts it
    // This also correctly reverses LEGACY purchase rows (created before the
    // sign fix wrongly INCREMENTED by amountDue): for those, overpayment=0 and
    // this applies −amountDue — the exact reversal of the legacy effect.
    const overpayment = Math.max(0, invoice.amountPaid.toNumber() - invoice.grandTotal.toNumber())
    const balanceReversal = isPurchaseInvoice
      ? amountDue - overpayment
      : overpayment - amountDue

    // §ATOMIC: All reversals in a single transaction.
    const voided = await db.$transaction(async (tx) => {
      // 1. Reverse product stock (retail-aware)
      for (const item of invoice.items) {
        if (item.productId && item.product) {
          const product = item.product
          // Re-verify ownership inside the transaction
          const owned = await tx.product.findFirst({
            where: { id: product.id, businessId: business.id },
          })
          if (!owned) throw new Error(`Product not found or does not belong to this business: ${product.id}`)

          if (isPurchaseInvoice) {
            // Purchase: stock was incremented, so decrement to reverse
            await tx.product.update({
              where: { id: product.id },
              data: { stock: { decrement: item.quantity } },
            })
          } else {
            // §PHASE-A/HIGH-2.3: retail detection now uses the DURABLE
            // isRetail flag captured at invoice creation — NOT the old
            // unitPrice≈retailSalePrice heuristic, which misdetected bulk
            // sales as retail whenever prices matched or the product's retail
            // price changed after the sale. Legacy items (isRetail NULL,
            // created before the column existed) fall back to the product's
            // CURRENT retail capability flag.
            // P0 #14: Strictly respect the saved item.isRetail snapshot.
            // Only fall back to product's retailEnabled when item.isRetail is null/undefined (legacy rows).
            // If item.isRetail === false, it was a bulk sale — do NOT fall back.
            const itemIsRetail: boolean = item.isRetail === true
              ? true
              : (item.isRetail === null || item.isRetail === undefined)
                ? !!(product.retailEnabled && (product as any).conversionFactor)
                : false // item.isRetail === false → bulk sale, no fallback

            if (itemIsRetail && (product as any).conversionFactor) {
              // Retail sale: the quantity was consumed from the loose pool
              // (bulk bags may have been cut open at sale time — the sale's
              // deduction engine may have converted bags to loose). Return
              // the quantity to looseStock, then re-bag the overflow
              // (Loose Overflow Rule, PRD Part 11 §4.1) via the shared
              // stock engine — total sub-units are restored exactly.
              const returnedLoose = (product.looseStock || 0) + item.quantity
              const { bulkStock, looseStock } = normalizeStock({
                stock: product.stock,
                looseStock: returnedLoose,
                conversionFactor: (product as any).conversionFactor,
                retailUnit: (product as any).retailUnit || null,
              })
              await tx.product.update({
                where: { id: product.id },
                data: { stock: bulkStock, looseStock },
              })
            } else {
              // Bulk sale: stock was decremented → restore stock
              await tx.product.update({
                where: { id: product.id },
                data: { stock: { increment: item.quantity } },
              })
            }
          }
        }
      }

      // 2. Reverse party balance — direction-aware + overpayment-aware
      // §CONCURRENCY-FIX: atomic signed increment — safe against concurrent updates.
      let currentPartyBalance: number | null = null
      if (invoice.partyId && balanceReversal !== 0) {
        const party = await tx.party.findFirst({
          where: { id: invoice.partyId, businessId: business.id },
        })
        if (party) {
          const updated = await tx.party.update({
            where: { id: party.id },
            data: { balance: { increment: balanceReversal } },
            select: { balance: true },
          })
          currentPartyBalance = updated.balance.toNumber()
        }
      } else if (invoice.party) {
        currentPartyBalance = invoice.party.balance.toNumber()
      }

      // 3. Create a reversal transaction for audit trail
      // §P16-STEP2: Void reversal is a CONTRA entry — excluded from Revenue,
      // Operating Expense, COGS, and Cash Flow aggregates. subtype=void_reversal.
      if (invoice.partyId) {
        await tx.transaction.create({
          data: {
            businessId: business.id,
            partyId: invoice.partyId,
            type: isPurchaseInvoice ? 'credit' : 'debit', // §PHASE-A: contra entry — sale void = money out; purchase void = money back in
            amount: invoice.grandTotal,
            balanceAfter: currentPartyBalance,
            description: `Invoice ${invoice.invoiceNumber} voided/cancelled`,
            category: 'Invoice Voided',
            invoiceId: invoice.id,
            transactionSubtype: 'void_reversal',
            source: 'system',
          },
        })
      }

      // 4. §PHASE-B/HIGH-5.2: reverse the reward accrual ATOMICALLY with the
      //    void — event removed (deleteMany-first idempotent gate), cycle
      //    profit decremented, UNLOCKED→ACTIVE reverted when the reward has
      //    NOT been given and the cycle falls back under threshold, and the
      //    reward-outbox row terminal-closed so the cron never accrues a
      //    voided invoice. Errors roll the whole void back — money integrity
      //    first (we never commit a void while its reward profit remains).
      const rewardReversal = await reverseInvoiceRewardAccrual(
        business.id,
        invoice.id,
        tx,
      )

      // 5. Mark invoice as void (soft delete — keeps record for audit)
      const updated = await tx.invoice.update({
        where: { id: invoice.id },
        data: { status: 'void' },
      })

      return { invoice: updated, rewardReversal }
    })

    // §PHASE-B/HIGH-5.2 RACE-SWEEP: if the outbox cron accrued this invoice
    // while the void transaction was in flight (committed between our find
    // and our commit — or exactly at commit), the in-tx reversal missed it.
    // One idempotent post-commit pass catches that window: if no event
    // exists it is a no-op (deleteMany-first gate). Fire-and-forget —
    // non-fatal by design (the sweep itself is safe to retry on the next cron
    // beat's reconciliation only if an event exists; see reward-reconciliation).
    reverseInvoiceRewardAccrual(business.id, invoice.id).catch((e) =>
      console.error('Post-void reward reversal sweep failed (non-fatal):', e)
    )

    // 5. Trigger grade recalculation (fire-and-forget, outside transaction)
    if (invoice.partyId) {
      recalculatePartyGrade(invoice.partyId).catch(() => {})
    }

    // §AUDIT-LOG: Log the invoice void/cancellation
    await logAudit({
      businessId: business.id,
      action: AUDIT_ACTIONS.INVOICE_VOID,
      entityType: ENTITY_TYPES.INVOICE,
      entityId: invoice.id,
      description: `Invoice ${invoice.invoiceNumber} voided (₹${invoice.grandTotal})`,
      metadata: JSON.stringify({
        invoiceNumber: invoice.invoiceNumber,
        grandTotal: invoice.grandTotal,
        partyId: invoice.partyId,
        // §PHASE-B/HIGH-5.2: reward reversal outcome for the audit trail
        rewardReversed: voided.rewardReversal?.reversed === true,
        rewardCycleId: voided.rewardReversal?.cycleId ?? null,
        rewardOutboxCancelled: voided.rewardReversal?.outboxCancelled === true,
      }),
    })

    return NextResponse.json(serializeDecimals({
      ok: true,
      invoice: voided.invoice,
      // §PHASE-B/HIGH-5.2: reward reversal outcome (for observability/tests)
      rewardReversal: voided.rewardReversal,
    }))
  } catch (e: any) {
    return apiError(e, "Void failed")
  }
}

