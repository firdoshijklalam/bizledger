import { NextRequest, NextResponse } from 'next/server'
import { db, getCurrentBusiness } from '@/lib/db'
import { apiError } from '@/lib/api-error'

// /api/purchase-orders/[id]/receive — mark PO as received and restock items.
// Security: verifies the PO belongs to the current business.
//
// §PHASE-A/HIGH-3.3: Double-receive guard + atomicity. Previously:
//   - No status guard → calling receive twice RESTOCKED TWICE (phantom stock).
//   - The PO status flip + per-item stock updates were separate writes — a
//     mid-loop failure left the PO un-received with some items restocked.
// Now: status is verified OUTSIDE the transaction (fast 4xx) AND re-verified
// INSIDE the $transaction (race guard against two concurrent receive calls);
// status flip + all stock writes commit or roll back together.
export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params

    // Multi-tenant isolation
    const business = await getCurrentBusiness()
    if (!business) return NextResponse.json({ error: 'No business' }, { status: 400 })

    const po = await db.purchaseOrder.findFirst({
      where: { id, businessId: business.id },
      include: { items: true },
    })
    if (!po) return NextResponse.json({ error: 'Not found in your business' }, { status: 404 })

    // §HIGH-3.3: an already-received PO must never restock again.
    if (po.status === 'received') {
      return NextResponse.json({ error: 'Purchase order already received' }, { status: 409 })
    }
    if (po.status === 'cancelled') {
      return NextResponse.json({ error: 'Cannot receive a cancelled purchase order' }, { status: 400 })
    }

    const restocked: any[] = []

    await db.$transaction(async (tx) => {
      // §RACE-GUARD: re-verify INSIDE the transaction. Two concurrent receive
      // calls both pass the outer check; only the first commits — the loser
      // throws here and its (duplicate) stock increments roll back.
      const fresh = await tx.purchaseOrder.findUnique({ where: { id }, select: { status: true } })
      if (fresh?.status === 'received') {
        throw new Error('ALREADY_RECEIVED')
      }

      for (const it of po.items) {
        if (it.matchedProductId) {
          // Verify product belongs to this business before incrementing
          const product = await tx.product.findFirst({
            where: { id: it.matchedProductId, businessId: business.id },
          })
          if (product) {
            await tx.product.update({ where: { id: it.matchedProductId }, data: { stock: { increment: it.quantity } } })
            restocked.push({ productName: it.productName, quantity: it.quantity, action: 'restocked', productId: it.matchedProductId })
          }
        } else {
          const p = await tx.product.create({ data: { businessId: business.id, name: it.productName, category: it.category, purchasePrice: it.unitPrice, salePrice: it.unitPrice, stock: it.quantity, supplierId: po.supplierId } })
          restocked.push({ productName: it.productName, quantity: it.quantity, action: 'created', productId: p.id })
        }
      }

      // §ATOMIC: status flip LAST, inside the same transaction.
      await tx.purchaseOrder.update({ where: { id }, data: { status: 'received', receivedAt: new Date() } })
    })

    return NextResponse.json({ received: true, restocked })
  } catch (e: any) {
    // §HIGH-3.3: concurrent double-receive → 409, not 500.
    if (String(e?.message).includes('ALREADY_RECEIVED')) {
      return NextResponse.json({ error: 'Purchase order already received' }, { status: 409 })
    }
    return apiError(e, "Request failed")
  }
}
