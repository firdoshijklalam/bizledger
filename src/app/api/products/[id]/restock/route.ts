import { NextRequest, NextResponse } from 'next/server'
import { db, getCurrentBusiness } from '@/lib/db'
import { apiError } from '@/lib/api-error'
import { logAudit, AUDIT_ACTIONS, ENTITY_TYPES } from '@/lib/audit'
import { requireRole } from '@/lib/auth/session'
import { computeWeightedAveragePrice, effectiveBulkUnits } from '@/lib/stock-engine'
import { isNotificationChannelEnabled } from '@/lib/notification-channels'

// POST /api/products/[id]/restock — quick stock increment
// Security: verifies the product belongs to the current business.
// §RBAC: Requires OWNER or ADMIN — STAFF must not be able to manually
// inflate stock levels (manual restock is an owner-controlled operation
// because it directly affects inventory valuation and audit trail).
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    // §RBAC: Require OWNER or ADMIN.
    const user = await requireRole(['OWNER', 'ADMIN'])
    if (user instanceof NextResponse) return user

    const { id } = await params
    const body = await req.json()

    // P0 #36: Strict quantity validation — accept valid JSON numbers (10.5) and strict numeric strings ("10.50"), reject "1.5.5", <=0, NaN
    const rawQty = body.quantity
    let addQty: number
    if (typeof rawQty === 'number') {
      if (!Number.isFinite(rawQty) || rawQty <= 0) {
        return NextResponse.json({ error: 'Quantity must be a positive finite number' }, { status: 400 })
      }
      addQty = rawQty
    } else if (typeof rawQty === 'string') {
      const trimmed = rawQty.trim()
      if (!/^\d+(\.\d+)?$/.test(trimmed)) {
        return NextResponse.json({ error: 'Quantity must be a valid positive number (e.g., "10" or "10.50")' }, { status: 400 })
      }
      addQty = Number(trimmed)
      if (addQty <= 0 || addQty > 100_000_000) {
        return NextResponse.json({ error: 'Quantity must be between 1 and 100,000,000' }, { status: 400 })
      }
    } else {
      return NextResponse.json({ error: 'Quantity is required' }, { status: 400 })
    }

    // §PHASE-B/HIGH-3.2: OPTIONAL per-unit purchase price for the incoming
    // goods. When provided (> 0), the product's purchasePrice becomes the
    // moving WEIGHTED AVERAGE of what is on hand vs what is arriving — so
    // P&L / COGS keep tracking the real blended cost. Omitted → stock-only
    // increment, price untouched (backward compatible).
    // P0 #14: Trim before parsing to avoid " " → 0 silent ignore
    const rawPrice = body.purchasePrice
    const incomingPrice: number | null =
      rawPrice === undefined || rawPrice === null || String(rawPrice).trim() === '' ? null : Number(String(rawPrice).trim())
    if (incomingPrice !== null && (!Number.isFinite(incomingPrice) || incomingPrice < 0)) {
      return NextResponse.json({ error: 'Invalid purchasePrice: must be a non-negative number' }, { status: 400 })
    }

    // Multi-tenant isolation: get current business, verify ownership
    const business = await getCurrentBusiness()
    if (!business) {
      return NextResponse.json({ error: 'No business found' }, { status: 400 })
    }

    const existing = await db.product.findFirst({
      where: { id, businessId: business.id },
    })
    if (!existing) {
      return NextResponse.json({ error: 'Product not found in your business' }, { status: 404 })
    }

    // §PHASE-B/HIGH-3.2: blend the price only when the caller sent one.
    // Valuation weight = effectiveBulkUnits (loose pool included).
    let newPurchasePrice: number | undefined
    if (incomingPrice !== null && incomingPrice > 0) {
      newPurchasePrice = computeWeightedAveragePrice({
        currentQty: effectiveBulkUnits(existing as any),
        currentPrice: existing.purchasePrice.toNumber(),
        incomingQty: addQty,
        incomingPrice,
      })
    }

    const updated = await db.product.update({
      where: { id },
      data: {
        stock: { increment: addQty },
        ...(newPurchasePrice !== undefined && newPurchasePrice !== existing.purchasePrice.toNumber()
          ? { purchasePrice: newPurchasePrice }
          : {}),
      },
    })

    // §AUDIT-LOG: Log the restock action
    await logAudit({
      businessId: business.id,
      action: AUDIT_ACTIONS.RESTOCK,
      entityType: ENTITY_TYPES.PRODUCT,
      entityId: id,
      description: `Restocked ${existing.name}: +${addQty} ${existing.unit} (was ${existing.stock}, now ${updated.stock})${newPurchasePrice !== undefined ? `; purchasePrice → ₹${newPurchasePrice} (weighted avg)` : ''}`,
      metadata: JSON.stringify({ productId: id, productName: existing.name, addedQty: addQty, oldStock: existing.stock, newStock: updated.stock, incomingPrice, newPurchasePrice: newPurchasePrice ?? null }),
    })

    // §STOCK-MOVEMENT: Record the stock movement for audit trail
    await db.stockMovement.create({
      data: {
        businessId: business.id,
        productId: id,
        type: 'purchase',
        quantity: addQty,
        balanceAfter: updated.stock,
        referenceType: 'manual',
        description: `Manual restock: +${addQty} ${existing.unit}`,
      },
    }).catch(() => {}) // non-fatal if StockMovement table doesn't exist yet

    // §LOW-STOCK-NOTIFICATION: Check if product was low-stock before restock
    // and now is above threshold → create notification
    const wasLowStock = existing.stock <= existing.lowStockThreshold
    const isNowAboveThreshold = updated.stock > updated.lowStockThreshold
    if (wasLowStock && isNowAboveThreshold) {
      try {
        const lowStockEnabled = await isNotificationChannelEnabled(business.id, 'lowStock')
        if (lowStockEnabled) {
          await db.notification.create({
            data: {
              businessId: business.id,
              type: 'low-stock',
              title: 'Low Stock Resolved',
              body: `${existing.name} is now back in stock (${updated.stock} ${updated.unit})`,
              link: `inventory`,
              isRead: false,
            },
          })
        }
      } catch (notifErr) {
        console.error('Low-stock resolution notification failed (non-fatal):', notifErr)
      }
    }

    return NextResponse.json({ ok: true, product: updated })
  } catch (e) {
    return apiError(e, "Request failed")
  }
}
