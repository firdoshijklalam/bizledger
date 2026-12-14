import { NextRequest, NextResponse } from 'next/server'
import { db, getCurrentBusiness } from '@/lib/db'
import { generateSearchTags } from '@/lib/transliteration'
import { apiError } from '@/lib/api-error'
import { requireRole } from '@/lib/auth/session'
import { serializeDecimals } from '@/lib/decimal-serializer'

// /api/products/[id] — CRUD for a single product.
// Security: all operations verify the product belongs to the current business.
// §RBAC: PUT (adjust stock, prices, retail config) and DELETE require
// OWNER/ADMIN. STAFF users must not be able to adjust stock levels (manual
// restock is owner-controlled), alter prices, or delete products.

async function getBusinessId() {
  const business = await getCurrentBusiness()
  return business?.id ?? null
}

// GET /api/products/[id]
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const businessId = await getBusinessId()
  if (!businessId) return NextResponse.json({ error: 'No business' }, { status: 400 })

  try {
    const product = await db.product.findFirst({
      where: { id, businessId },
      include: { images: { orderBy: { order: 'asc' } } },
    })
    if (!product) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    return NextResponse.json(serializeDecimals(product))
  } catch (e: any) {
    // Fallback: return product without images relation (may not exist in Neon yet)
    try {
      const product = await db.product.findFirst({ where: { id, businessId } })
      if (!product) return NextResponse.json({ error: 'Not found' }, { status: 404 })
      return NextResponse.json(serializeDecimals({ ...product, images: [] }))
    } catch (e2: any) {
      return apiError(e2, "Database error")
    }
  }
}

// PUT /api/products/[id]
export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    // §RBAC: Require OWNER or ADMIN — STAFF must not adjust stock or alter prices.
    const user = await requireRole(['OWNER', 'ADMIN'])
    if (user instanceof NextResponse) return user

    const { id } = await params
    const businessId = await getBusinessId()
    if (!businessId) return NextResponse.json({ error: 'No business' }, { status: 400 })

    const existing = await db.product.findFirst({ where: { id, businessId } })
    if (!existing) return NextResponse.json({ error: 'Not found in your business' }, { status: 404 })

    const body = await req.json()

    // §INPUT-VALIDATION: Validate numeric fields — reject negative values
    const purchasePrice = body.purchasePrice !== undefined ? Number(body.purchasePrice) : existing.purchasePrice.toNumber()
    const salePrice = body.salePrice !== undefined ? Number(body.salePrice) : existing.salePrice.toNumber()
    const stock = body.stock !== undefined ? Number(body.stock) : existing.stock
    const gstRate = body.gstRate !== undefined ? Number(body.gstRate) : existing.gstRate
    const looseStock = body.looseStock !== undefined ? Number(body.looseStock) : (existing as any).looseStock ?? 0
    const lowStockThreshold = body.lowStockThreshold !== undefined ? Number(body.lowStockThreshold) : existing.lowStockThreshold
    if (purchasePrice < 0) return NextResponse.json({ error: 'Purchase price cannot be negative' }, { status: 400 })
    if (salePrice < 0) return NextResponse.json({ error: 'Sale price cannot be negative' }, { status: 400 })
    if (stock < 0) return NextResponse.json({ error: 'Stock cannot be negative' }, { status: 400 })
    if (looseStock < 0) return NextResponse.json({ error: 'Loose stock cannot be negative' }, { status: 400 })
    if (lowStockThreshold < 0) return NextResponse.json({ error: 'Low stock threshold cannot be negative' }, { status: 400 })
    if (gstRate < 0 || gstRate > 40) return NextResponse.json({ error: 'GST rate must be between 0 and 40' }, { status: 400 })
    // P0 #35: GST rate allowed values — accept standard Indian slabs + common rates, reject nonsensical values
    const standardGstRates = [0, 0.25, 3, 5, 12, 18, 28, 40]
    if (!standardGstRates.includes(gstRate) && !Number.isInteger(gstRate)) {
      return NextResponse.json({ error: 'GST rate must be a standard rate (0, 0.25, 3, 5, 12, 18, 28, 40) or integer value' }, { status: 400 })
    }

    // §PRODUCT-FEEDBACK-DELAY: optional per-product override (1–168 integer
    // hours, same bounds as the global AppSettings value). Semantics:
    //   - undefined (field omitted) → keep the existing value (Prisma no-op)
    //   - null / '' / 0 → reset to null = use the AppSettings default
    //   - integer 1–168 → override
    // (see resolveEffectiveFeedbackDelay in src/lib/product-feedback.ts)
    let feedbackDelayHours: number | null | undefined
    if (body.feedbackDelayHours !== undefined) {
      const raw = body.feedbackDelayHours
      if (raw === null || raw === '' || Number(raw) === 0) {
        feedbackDelayHours = null
      } else {
        const n = Number(raw)
        if (!Number.isInteger(n) || n < 1 || n > 168) {
          return NextResponse.json({ error: 'Feedback delay must be an integer between 1 and 168 hours' }, { status: 400 })
        }
        feedbackDelayHours = n
      }
    }

    // §3: Regenerate search tags if name changed
    const searchTags = body.name !== existing.name
      ? JSON.stringify(generateSearchTags(body.name || ''))
      : undefined
    const updated = await db.product.update({
      where: { id },
      data: {
        name: body.name,
        sku: body.sku,
        category: body.category,
        unit: body.unit,
        purchasePrice,
        salePrice,
        mrp: body.mrp ? Number(body.mrp) : null,
        wholesalePrice: body.wholesalePrice ? Number(body.wholesalePrice) : null,
        gstRate,
        stock,
        looseStock,
        lowStockThreshold,
        supplierId: body.supplierId || null,
        // PRD Part 11: Dual-stock + retail config
        retailEnabled: body.retailEnabled ?? false,
        retailUnit: body.retailEnabled ? (body.retailUnit || null) : null,
        conversionFactor: body.retailEnabled ? (Number(body.conversionFactor) || null) : null,
        retailSalePrice: body.retailEnabled ? (Number(body.retailSalePrice) || 0) : null,
        retailMrp: body.retailEnabled ? (body.retailMrp ? Number(body.retailMrp) : null) : null,
        subCategory: body.subCategory || null,
        feedbackDelayHours,
        // PRD Part 35: AI auto-fill + nested category + publishing
        description: body.description || null,
        isPublished: body.isPublished ?? true,
        categoryPath: body.categoryPath || null,
        ...(searchTags ? { searchTags } : {}),
      },
    })
    return NextResponse.json(serializeDecimals(updated))
  } catch (e) {
    return apiError(e, "Request failed")
  }
}

// DELETE /api/products/[id]
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    // §RBAC: Require OWNER or ADMIN — destructive operation.
    const user = await requireRole(['OWNER', 'ADMIN'])
    if (user instanceof NextResponse) return user

    const { id } = await params
    const businessId = await getBusinessId()
    if (!businessId) return NextResponse.json({ error: 'No business' }, { status: 400 })

    const existing = await db.product.findFirst({ where: { id, businessId } })
    if (!existing) return NextResponse.json({ error: 'Not found in your business' }, { status: 404 })

    // P0 #34: Block delete if product is referenced in invoices, POs, or stock movements
    const [invoiceItems, poItems, stockMovements] = await Promise.all([
      db.invoiceItem.count({ where: { productId: id } }),
      db.purchaseOrderItem.count({ where: { matchedProductId: id } }),
      db.stockMovement.count({ where: { productId: id } }),
    ])
    if (invoiceItems > 0 || poItems > 0 || stockMovements > 0) {
      return NextResponse.json(
        { error: 'Cannot delete product — it has associated invoices, purchase orders, or stock movements. Archive instead.' },
        { status: 409 }
      )
    }

    await db.product.delete({ where: { id } })
    return NextResponse.json({ ok: true })
  } catch (e) {
    return apiError(e, "Request failed")
  }
}
