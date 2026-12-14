import { NextRequest, NextResponse } from 'next/server'
import { db, getCurrentBusiness } from '@/lib/db'
import { generateSearchTags } from '@/lib/transliteration'
import { apiError } from '@/lib/api-error'
import { requireRole } from '@/lib/auth/session'
import { serializeDecimals } from '@/lib/decimal-serializer'
import { isNotificationChannelEnabled } from '@/lib/notification-channels'

// /api/parties/[id] — CRUD for a single party.
// Security: all operations verify the party belongs to the current business.
// §RBAC: PUT (modify party — name, credit limit, grade override) and DELETE
// (remove party ledger) require OWNER/ADMIN. STAFF must not be able to alter
// credit limits (would allow self-approving credit) or wipe a customer ledger.

async function getBusinessId() {
  const business = await getCurrentBusiness()
  return business?.id ?? null
}

// GET /api/parties/[id]
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const businessId = await getBusinessId()
  if (!businessId) return NextResponse.json({ error: 'No business' }, { status: 400 })

  try {
    const party = await db.party.findFirst({
      where: { id, businessId },
      include: {
        transactions: { orderBy: { createdAt: 'desc' }, take: 100 },
        invoices: { orderBy: { createdAt: 'desc' }, take: 20 },
        partyNotes: { orderBy: { createdAt: 'desc' } },
      },
    })
    if (!party) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    return NextResponse.json(serializeDecimals(party))
  } catch (e: any) {
    // Fallback: try without partyNotes (may not exist in Neon yet)
    try {
      const party = await db.party.findFirst({
        where: { id, businessId },
        include: {
          transactions: { orderBy: { createdAt: 'desc' }, take: 100 },
          invoices: { orderBy: { createdAt: 'desc' }, take: 20 },
        },
      })
      if (!party) return NextResponse.json({ error: 'Not found' }, { status: 404 })
      return NextResponse.json(serializeDecimals({ ...party, partyNotes: [] }))
    } catch (e2: any) {
      // Last resort: return party without any relations
      try {
        const party = await db.party.findFirst({ where: { id, businessId } })
        if (!party) return NextResponse.json({ error: 'Not found' }, { status: 404 })
        return NextResponse.json(serializeDecimals({ ...party, transactions: [], invoices: [], partyNotes: [] }))
      } catch (e3: any) {
        return apiError(e3, "Database error")
      }
    }
  }
}

// PUT /api/parties/[id]
export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    // §RBAC: Require OWNER or ADMIN — STAFF must not modify credit limits or grades.
    const user = await requireRole(['OWNER', 'ADMIN'])
    if (user instanceof NextResponse) return user

    const { id } = await params
    const businessId = await getBusinessId()
    if (!businessId) return NextResponse.json({ error: 'No business' }, { status: 400 })

    // Verify ownership
    const existing = await db.party.findFirst({ where: { id, businessId } })
    if (!existing) return NextResponse.json({ error: 'Not found in your business' }, { status: 404 })

    const body = await req.json()

    // §INPUT-VALIDATION: Validate fields
    if (body.name !== undefined && (!body.name || typeof body.name !== 'string' || body.name.trim().length === 0)) {
      return NextResponse.json({ error: 'Party name cannot be empty' }, { status: 400 })
    }
    if (body.creditLimit !== undefined && body.creditLimit !== null && body.creditLimit !== '') {
      const cl = Number(body.creditLimit)
      if (isNaN(cl) || cl < 0) return NextResponse.json({ error: 'Credit limit cannot be negative' }, { status: 400 })
    }

    // §3: Regenerate search tags if name changed
    const searchTags = body.name !== existing.name
      ? JSON.stringify(generateSearchTags(body.name || ''))
      : undefined
    
    // P0 #2: Credit limit tri-state with trim — handle undefined (no change), null/"" (clear), 0 (block), >0 (limit)
    const rawCreditLimit = body.creditLimit
    const trimmedCreditLimit = typeof rawCreditLimit === 'string' ? rawCreditLimit.trim() : rawCreditLimit
    const creditLimitValue =
      trimmedCreditLimit === undefined
        ? undefined
        : trimmedCreditLimit === null || trimmedCreditLimit === ''
          ? null
          : Number(trimmedCreditLimit)
    
    // §GRADE-CHANGE-NOTIFICATION: Detect grade change and create notification
    const gradeChanged = body.qualityGrade !== undefined && body.qualityGrade !== existing.qualityGrade
    const oldGrade = existing.qualityGrade
    const newGrade = gradeChanged ? body.qualityGrade : existing.qualityGrade
    
    const updated = await db.party.update({
      where: { id },
      data: {
        name: body.name !== undefined ? body.name.trim() : undefined,
        phone: body.phone,
        type: body.type,
        // §PHASE-B/MEDIUM-1.6: tri-state creditLimit — preserve explicit 0
        // ("no credit allowed") instead of coercing it to null (unlimited),
        // and only touch the column when the client actually sent it:
        //   undefined → leave unchanged (previously EVERY PUT without
        //               creditLimit silently WIPED it to null)
        //   null/""  → clear the limit
        //   0        → explicit zero-credit limit (blocks all credit sales)
        creditLimit: creditLimitValue,
        address: body.address,
        gstin: body.gstin,
        notes: body.notes,
        qualityGrade: body.qualityGrade,
        gradeOverrideReason: body.gradeOverrideReason || null,
        // §GROUP-MEMBERS: Allow updating buyerGroup for tiered pricing
        buyerGroup: body.buyerGroup !== undefined ? body.buyerGroup : undefined,
        ...(searchTags ? { searchTags } : {}),
      },
    })

    // §GRADE-CHANGE-NOTIFICATION: Fire after successful update
    if (gradeChanged) {
      try {
        const gradeEnabled = await isNotificationChannelEnabled(businessId, 'gradeChanges')
        if (gradeEnabled) {
          await db.notification.create({
            data: {
              businessId,
              type: 'grade',
              title: 'Customer Grade Changed',
              body: `${updated.name} grade changed: ${oldGrade} → ${newGrade}`,
              link: `khata`,
              isRead: false,
            },
          })
        }
      } catch (notifErr) {
        console.error('Grade change notification failed (non-fatal):', notifErr)
      }
    }

    return NextResponse.json(serializeDecimals(updated))
  } catch (e) {
    return apiError(e, "Request failed")
  }
}

// DELETE /api/parties/[id]
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    // §RBAC: Require OWNER or ADMIN — destructive operation.
    const user = await requireRole(['OWNER', 'ADMIN'])
    if (user instanceof NextResponse) return user

    const { id } = await params
    const businessId = await getBusinessId()
    if (!businessId) return NextResponse.json({ error: 'No business' }, { status: 400 })

    const existing = await db.party.findFirst({
      where: { id, businessId },
      include: {
        invoices: { select: { id: true }, take: 1 },
        transactions: { select: { id: true }, take: 1 },
      },
    })
    if (!existing) return NextResponse.json({ error: 'Not found in your business' }, { status: 404 })

    // Critical P1 Safety: Block delete if party has financial history or non-zero balance
    // to prevent orphaning invoices/transactions and data integrity violations.
    if (existing.invoices.length > 0) {
      return NextResponse.json(
        { error: 'Cannot delete party: has existing invoices. Archive instead.' },
        { status: 400 }
      )
    }
    if (existing.transactions.length > 0) {
      return NextResponse.json(
        { error: 'Cannot delete party: has existing transactions. Archive instead.' },
        { status: 400 }
      )
    }
    // existing.balance is Prisma Decimal — use toNumber() for comparison
    if (existing.balance.toNumber() !== 0) {
      return NextResponse.json(
        { error: 'Cannot delete party: non-zero balance. Settle up first.' },
        { status: 400 }
      )
    }

    await db.party.delete({ where: { id } })
    return NextResponse.json({ ok: true })
  } catch (e) {
    return apiError(e, "Request failed")
  }
}
