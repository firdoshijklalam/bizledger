/**
 * §PIN-HASH: Shared PIN hashing utility.
 * Used by /api/pin, /api/biometric/gate, and any other PIN verification.
 * 
 * Security:
 * - Requires NEXTAUTH_SECRET in production (checked lazily at runtime)
 * - Uses SHA-256 with secret-derived salt
 * - No hardcoded fallbacks in production
 */

import { createHash } from 'crypto'

const PIN_SALT_PREFIX = 'bizledger-pin-salt-v1'

/**
 * Get the PIN hashing secret. Throws in production if NEXTAUTH_SECRET is not set.
 * This is called LAZILY at request time so `npx next build` never breaks.
 */
function getPinSecret(): string {
  const secret = process.env.NEXTAUTH_SECRET
  if (!secret) {
    if (process.env.NODE_ENV === 'production') {
      // In production, we throw to enforce secret configuration
      throw new Error('NEXTAUTH_SECRET is required for PIN hashing in production')
    }
    // Dev fallback — only used when NEXTAUTH_SECRET not set locally
    console.warn('⚠️ NEXTAUTH_SECRET not set — PIN hashing using dev fallback. Set NEXTAUTH_SECRET in production!')
    return 'dev-fallback-secret-do-not-use-in-production'
  }
  return secret
}

/**
 * Hash a PIN using the shared secret.
 * Format: SHA-256(pin + secret + salt_prefix)
 */
export function hashPin(pin: string): string {
  const secret = getPinSecret()
  return createHash('sha256').update(pin + secret + PIN_SALT_PREFIX).digest('hex')
}

/**
 * Verify a PIN against a stored hash.
 * Uses timing-safe comparison.
 */
export function verifyPin(pin: string, storedHash: string): boolean {
  const computedHash = hashPin(pin)
  try {
    const a = Buffer.from(storedHash, 'hex')
    const b = Buffer.from(computedHash, 'hex')
    if (a.length !== b.length) return false
    // timingSafeEqual is not available in Edge runtime, but this runs in Node.js API routes
    // For true timing safety in Node, we use the built-in crypto.timingSafeEqual
    const { timingSafeEqual } = require('crypto')
    return timingSafeEqual(a, b)
  } catch {
    return false
  }
}

/**
 * Get the HMAC secret for request signing.
 * Same lazy-runtime enforcement of NEXTAUTH_SECRET.
 */
export function getHmacSecret(): string {
  const secret = process.env.NEXTAUTH_SECRET
  if (!secret) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('NEXTAUTH_SECRET is required for HMAC signing in production')
    }
    console.warn('⚠️ NEXTAUTH_SECRET not set — HMAC using dev fallback. Set NEXTAUTH_SECRET in production!')
    return 'dev-fallback-hmac-secret-do-not-use-in-production'
  }
  return secret
}