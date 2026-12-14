import { NextRequest, NextResponse } from 'next/server'
import { db, getCurrentBusiness } from '@/lib/db'
import { apiError } from '@/lib/api-error'
import { serializeDecimals } from '@/lib/decimal-serializer'

// /api/purchase-orders/[id] — CRUD for a single purchase order.
// Security: verifies the PO belongs to the current business.

async function getBusinessId() {
  const business = await getCurrentBusiness()
  return business?.id ?? null
}

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const businessId = await getBusinessId()
  if (!businessId) return NextResponse.json({ error: 'No business' }, { status: 400 })

  const po = await db.purchaseOrder.findFirst({
    where: { id, businessId },
    include: { items: true, supplier: true },
  })
  if (!po) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  // §DECIMAL-FIX-D: totalAmount + items.{unitPrice,transportFare,coolieCharge,totalCost} are Decimal
  return NextResponse.json(serializeDecimals(po))
}

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    const businessId = await getBusinessId()
    if (!businessId) return NextResponse.json({ error: 'No business' }, { status: 400 })

    const existing = await db.purchaseOrder.findFirst({ where: { id, businessId } })
    if (!existing) return NextResponse.json({ error: 'Not found in your business' }, { status: 404 })

    const body = await req.json()
    const newStatus = body.status

    // P0 #8: Block direct PUT transition to 'received' — receiving must go through
    // the atomic /receive endpoint with in-transaction guard to prevent double-receive
    if (newStatus === 'received' && existing.status !== 'received') {
      return NextResponse.json(
        { error: 'Cannot set status to "received" directly. Use the /receive endpoint to receive stock atomically.' },
        { status: 409 }
      )
    }

    // P0 #37: Enforce valid status transitions
    const validTransitions: Record<string, string[]> = {
      sent: ['dispatched', 'received', 'cancelled'],
      dispatched: ['received', 'cancelled'],
      received: ['cancelled'],
      cancelled: [], // terminal
    }
    const allowed = validTransitions[existing.status] || []
    if (newStatus && !allowed.includes(newStatus)) {
      return NextResponse.json(
        { error: `Invalid status transition: ${existing.status} → ${newStatus}. Allowed: ${allowed.join(', ') || 'none (terminal)'}` },
        { status: 400 }
      )
    }

    const data: any = { status: body.status }
    if (body.status === 'dispatched') data.dispatchedAt = new Date()
    if (body.status === 'received') data.receivedAt = new Date()
    if (body.notes !== undefined) data.notes = body.notes
    const po = await db.purchaseOrder.update({ where: { id }, data, include: { items: true, supplier: true } })
    // §DECIMAL-FIX-D: totalAmount + items.{unitPrice,transportFare,coolieCharge,totalCost} are Decimal
    return NextResponse.json(serializeDecimals(po))
  } catch (e) {
    return apiError(e, "Request failed")
  }
}
