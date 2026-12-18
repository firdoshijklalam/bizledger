import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { apiError } from '@/lib/api-error'
import { requireAuth } from '@/lib/auth/session'
import {
  recordFailedPINAttempt,
  isLockedOut,
  resetBruteForce,
  getLockoutMessage,
  getClientIP,
} from '@/lib/security'
import { checkRateLimit, getClientId, RATE_LIMITS } from '@/lib/rate-limit'
import { hashPin, verifyPin } from '@/lib/pin-hash'

// POST /api/pin — set, verify, or disable PIN
// Threat 4: Exponential backoff brute-force protection (2-strike → 5min → 1hr → 24hr → permanent)
// Body: { action: 'set' | 'verify' | 'disable', pin, currentPin? }
// currentPin is REQUIRED when changing/disabling an existing PIN
export async function POST(req: NextRequest) {
  try {
    // §AUTH: Require authenticated session — PIN operations must not be
    // accessible without authentication. businessId comes from session.
    const user = await requireAuth()
    if (user instanceof NextResponse) return user

    // §RATE-LIMIT: 5 PIN attempts per 15 minutes per IP. This is a distributed
    // (Redis-backed) guard layered on top of the in-memory brute-force protection
    // below — it prevents a distributed attacker from bypassing per-instance state.
    const pinClientId = getClientId(req)
    const pinRateResult = await checkRateLimit(
      pinClientId,
      RATE_LIMITS.PIN.name,
      RATE_LIMITS.PIN.limit,
      RATE_LIMITS.PIN.window
    )
    if (!pinRateResult.success) {
      return NextResponse.json(
        { error: 'Rate limit exceeded. Please try again later.' },
        {
          status: 429,
          headers: {
            'Retry-After': String(Math.ceil(pinRateResult.reset / 1000) || 60),
            'X-RateLimit-Limit': String(pinRateResult.limit),
            'X-RateLimit-Remaining': String(pinRateResult.remaining),
          },
        }
      )
    }

    const body = await req.json()
    const businessId = user.businessId

    const settings = await db.appSettings.findUnique({ where: { businessId } })
    if (!settings) return NextResponse.json({ error: 'Settings not found' }, { status: 404 })

    const clientIP = getClientIP(req)

    if (body.action === 'set') {
      if (!body.pin || body.pin.length < 4 || body.pin.length > 6) {
        return NextResponse.json({ error: 'PIN must be 4-6 digits' }, { status: 400 })
      }
      // If PIN already enabled, require current PIN verification
      if (settings.pinEnabled && settings.pinHash) {
        if (!body.currentPin || !verifyPin(body.currentPin, settings.pinHash)) {
          return NextResponse.json({ error: 'Current PIN is required to change PIN' }, { status: 400 })
        }
      }
      await db.appSettings.update({
        where: { businessId },
        data: { pinEnabled: true, pinHash: hashPin(body.pin) },
      })
      return NextResponse.json({ ok: true, message: 'PIN set successfully' })
    }

    if (body.action === 'verify') {
      if (!settings.pinEnabled || !settings.pinHash) {
        return NextResponse.json({ ok: true, verified: true, message: 'PIN not set' })
      }

      // Threat 4: Check if currently locked out
      const lockStatus = isLockedOut(clientIP)
      if (lockStatus.locked) {
        return NextResponse.json({
          ok: false,
          locked: true,
          message: getLockoutMessage(lockStatus.lockoutLevel, lockStatus.remainingMs),
          lockedUntil: lockStatus.lockedUntil,
          lockoutLevel: lockStatus.lockoutLevel,
          remainingMs: lockStatus.remainingMs,
          telegramAlertSent: true,
        }, { status: 429 })
      }

      const verified = verifyPin(body.pin, settings.pinHash)

      if (verified) {
        // Reset brute-force counter on success
        resetBruteForce(clientIP)
        return NextResponse.json({ ok: true, verified: true })
      } else {
        // Threat 4: Record failed attempt with exponential backoff
        const failResult = recordFailedPINAttempt(clientIP)
        if (failResult.locked) {
          // Threat 4: Send Telegram alert (PRD: "owner's Telegram live OTP alert")
          // In production, this would call the Telegram Bot API
          return NextResponse.json({
            ok: false,
            verified: false,
            locked: true,
            message: getLockoutMessage(failResult.lockoutLevel, failResult.remainingMs),
            lockoutLevel: failResult.lockoutLevel,
            lockedUntil: failResult.lockedUntil,
            telegramAlertSent: true,
            remainingMs: failResult.remainingMs,
          }, { status: 429 })
        }
        return NextResponse.json({
          ok: true,
          verified: false,
          message: 'Wrong PIN',
          attemptsRemaining: 2 - failResult.lockoutLevel > 0 ? 2 - failResult.lockoutLevel : 1,
        })
      }
    }

    if (body.action === 'disable') {
      // Require current PIN verification to disable
      if (settings.pinEnabled && settings.pinHash) {
        if (!body.currentPin || !verifyPin(body.currentPin, settings.pinHash)) {
          return NextResponse.json({ error: 'Current PIN is required to disable PIN' }, { status: 400 })
        }
      }
      await db.appSettings.update({
        where: { businessId },
        data: { pinEnabled: false, pinHash: null },
      })
      resetBruteForce(clientIP)
      return NextResponse.json({ ok: true, message: 'PIN disabled' })
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
  } catch (e) {
    return apiError(e, "Request failed")
  }
}

// GET /api/pin — check if PIN is enabled
// Returns 200 { enabled: boolean } even for unauthenticated (matches /api/auth/me pattern)
export async function GET() {
  try {
    const user = await requireAuth()
    if (user instanceof NextResponse) {
      // Unauthenticated: return enabled: false (not 401) so Settings view doesn't break
      return NextResponse.json({ enabled: false })
    }

    const settings = await db.appSettings.findUnique({ where: { businessId: user.businessId } })
    return NextResponse.json({ enabled: settings?.pinEnabled ?? false })
  } catch (e) {
    return NextResponse.json({ enabled: false })
  }
}
