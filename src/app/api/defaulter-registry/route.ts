import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireRole } from '@/lib/auth/session'
import { apiError } from '@/lib/api-error'
import { serializeDecimals } from '@/lib/decimal-serializer'

// Shared Defaulter Registry (PRD Part 32 §3).
// GET  — lookup by fingerprintHash / phone / name; ?action=seed seeds 3 demo
//        defaulters if registry is empty. If no params, returns last 20.
//        PUBLIC: read-only lookup is a shared safety feature for all merchants.
// POST — add a defaulter entry. §RBAC: OWNER/ADMIN only — adding someone to a
//        shared defaulter registry is a serious reputation-affecting action
//        and must not be exposed to unprivileged callers.

function normalizePhone(phone: string): string {
  // Strip all non-digits
  const digits = phone.replace(/\D/g, '')
  // If 10 digits, assume Indian number and add +91 prefix
  if (digits.length === 10) return '+91' + digits
  // If 12 digits starting with 91, add + prefix
  if (digits.length === 12 && digits.startsWith('91')) return '+' + digits
  // If already has +91 or other format, return as-is (best effort)
  if (phone.startsWith('+')) return phone
  // Fallback: return original
  return phone
}

function normalizePhoneForMatch(phone: string): string {
  // For matching: strip to last 10 digits (handles +91, 91, spaces, dashes)
  const digits = phone.replace(/\D/g, '')
  return digits.slice(-10)
}

const SEED_DEFAULTERS = [
  {
    partyName: 'Rahul Verma',
    partyPhone: '+919876543210',
    defaultAmount: 12500,
    merchantName: 'Sen Enterprise',
    merchantArea: 'Bhowanipore',
    notes: 'Multiple reminders ignored. Last invoice unpaid 90+ days.',
  },
  {
    partyName: 'Kavita Singh',
    partyPhone: '+919811122233',
    defaultAmount: 8200,
    merchantName: 'Sharma Trading Co.',
    merchantArea: 'Gariahat',
    notes: 'Cheque bounced twice. Phone unreachable.',
  },
  {
    partyName: 'Md. Aslam',
    partyPhone: '+919900112233',
    defaultAmount: 15000,
    merchantName: 'Maa Lakshmi Stores',
    merchantArea: 'Park Circus',
    notes: 'Closed shop, relocated without clearing dues.',
  },
]

async function seedIfEmpty() {
  const count = await db.defaulterRegistry.count()
  if (count > 0) return count
  // Normalize seed phones before insert
  const normalizedSeed = SEED_DEFAULTERS.map((d) => ({
    ...d,
    partyPhone: normalizePhone(d.partyPhone),
  }))
  await db.defaulterRegistry.createMany({ data: normalizedSeed })
  return SEED_DEFAULTERS.length
}

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url)
    const action = searchParams.get('action')
    const fingerprintHash = searchParams.get('fingerprintHash')
    const phone = searchParams.get('phone')
    const name = searchParams.get('name')

    if (action === 'seed') {
      const seeded = await seedIfEmpty()
      return NextResponse.json({ ok: true, seeded, message: 'Defaulter registry seeded with demo data' })
    }

    // Lookup by specific identifiers.
    if (fingerprintHash || phone || name) {
      const where: any = { status: 'active' }
      const orClauses: any[] = []
      if (fingerprintHash) orClauses.push({ fingerprintHash })
      if (phone) {
        // P0 #14: Normalize phone for matching — compare last 10 digits
        // to handle +91, 91, spaces, dashes, and legacy 10-digit formats
        const normalizedLookup = normalizePhoneForMatch(phone)
        // Match against normalized stored phones (last 10 digits)
        orClauses.push({
          partyPhone: {
            endsWith: normalizedLookup,
          },
        })
      }
      if (name) orClauses.push({ partyName: { contains: name } })
      if (orClauses.length === 1) Object.assign(where, orClauses[0])
      else where.OR = orClauses

      const matches = await db.defaulterRegistry.findMany({
        where,
        orderBy: { reportedAt: 'desc' },
        take: 50,
      })
      // §DECIMAL-FIX-C: matches are DefaulterRegistry records with
      // defaultAmount Decimal — wrap whole payload.
      return NextResponse.json(serializeDecimals({ count: matches.length, defaulters: matches }))
    }

    // Default: return last 20 defaulters.
    const defaulters = await db.defaulterRegistry.findMany({
      orderBy: { reportedAt: 'desc' },
      take: 20,
    })
    // §DECIMAL-FIX-C: defaulters are DefaulterRegistry records with
    // defaultAmount Decimal — wrap whole payload.
    return NextResponse.json(serializeDecimals({ count: defaulters.length, defaulters }))
  } catch (e) {
    return apiError(e, "Request failed")
  }
}

export async function POST(req: NextRequest) {
  try {
    // §RBAC: Adding a defaulter to the shared registry requires OWNER/ADMIN.
    const user = await requireRole(['OWNER', 'ADMIN'])
    if (user instanceof NextResponse) return user

    const body = await req.json()
    if (!body.partyName || !body.merchantName) {
      return NextResponse.json(
        { error: 'partyName and merchantName are required' },
        { status: 400 }
      )
    }

    // P0 #14: Normalize phone on write to canonical +91 format
    const normalizedPhone = body.partyPhone ? normalizePhone(body.partyPhone) : null

    const record = await db.defaulterRegistry.create({
      data: {
        fingerprintHash: body.fingerprintHash ?? null,
        partyName: body.partyName,
        partyPhone: normalizedPhone,
        defaultAmount: Number(body.defaultAmount ?? 0),
        merchantName: body.merchantName,
        merchantArea: body.merchantArea ?? null,
        notes: body.notes ?? null,
        status: body.status ?? 'active',
      },
    })
    // §DECIMAL-FIX-C: record is a DefaulterRegistry with defaultAmount Decimal.
    return NextResponse.json(serializeDecimals({ ok: true, defaulter: record }))
  } catch (e) {
    return apiError(e, "Request failed")
  }
}
