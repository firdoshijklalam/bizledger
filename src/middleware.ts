import { NextRequest, NextResponse } from 'next/server'
import {
  isIPBlocked,
  getClientIP,
  isLockedOut,
} from '@/lib/security-edge'
import { SESSION_COOKIE } from '@/lib/auth/session-cookie'

/**
 * PRD Part 34 — Threat Matrix Middleware
 *
 * Threat 2: IP blocking (tamper detection → auto-block)
 * Threat 3: HSTS / Strict HTTPS Transport Security headers
 * Threat 4: Brute-force lockout check on auth routes
 *
 * Note: HMAC signature verification is done in individual route handlers
 * (not middleware) because Next.js Edge middleware can't read request bodies.
 *
 * This middleware:
 * 1. Checks if the client IP is blocked (tamper detection)
 * 2. Checks brute-force lockout on auth routes (/api/pin, /api/biometric/gate)
 * 3. Adds security headers (HSTS, X-Content-Type-Options, X-Frame-Options, etc.)
 * 4. §AUTH-GATE: redirects unauthenticated PAGE loads ('/') to /login BEFORE
 *    AppShell mounts, so protected APIs (/api/business, /api/notifications…)
 *    are never called without a session — no console 401 noise on logged-out
 *    visits (see the gate below for the full rationale).
 */

// Check if a path matches any pattern in a list
function matchesRoute(pathname: string, routes: string[]): boolean {
  return routes.some((route) => pathname.startsWith(route))
}

export function middleware(req: NextRequest) {
  const pathname = req.nextUrl.pathname
  const clientIP = getClientIP(req)

  // §AUTH-GATE (client-requested fix): check the session BEFORE the app page
  // mounts. Previously an unauthenticated visit to '/' mounted AppShell, which
  // immediately fired /api/business AND /api/notifications?limit=1 in parallel
  // — two console 401s on every logged-out load before the client-side
  // redirect to /login could run. Now the user is bounced to /login BEFORE
  // any component (and therefore any protected API call) runs.
  //
  // - PRESENCE-ONLY check (no DB round-trip): the cookie is httpOnly, so the
  //   browser JS cannot pre-check it — but the server can, cheaply, in the
  //   edge middleware. Cryptographic validation still happens in the API
  //   routes (validateSession / getCurrentBusiness). A stale/expired cookie
  //   still mounts AppShell; the existing §AUTH-REDIRECT there (401 →
  //   /login, see app-shell.tsx bootstrap) covers that rare path.
  // - API routes are NOT gated here — they enforce their own JSON 401s
  //   (that is their auth contract; the login pre-check /api/auth/me
  //   returns 200 + ok:false instead of 401 for the same no-noise reason).
  // - §NEXT-PARAM: the original path+query (e.g. /?payment=token,
  //   /?store=slug) is preserved so the login page can send the user back
  //   to the exact location after signing in.
  if (pathname === '/' && !req.cookies.has(SESSION_COOKIE)) {
    const loginUrl = req.nextUrl.clone()
    loginUrl.pathname = '/login'
    loginUrl.search = ''
    loginUrl.searchParams.set('next', pathname + req.nextUrl.search)
    return NextResponse.redirect(loginUrl)
  }

  // In development mode: skip IP blocking and brute-force checks
  // (avoids false positives from dev tools and sandbox environment)
  if (process.env.NODE_ENV === 'production') {
    // Threat 2: IP blocking — check if IP is banned
    const blockStatus = isIPBlocked(clientIP)
    if (blockStatus.blocked) {
      return NextResponse.json(
        {
          error: 'Access denied',
          reason: blockStatus.reason,
          message: 'Your IP has been blocked due to suspicious activity. Contact support.',
          expiresAt: blockStatus.expiresAt,
        },
        { status: 403 }
      )
    }

    // Threat 4: Check brute-force lockout on auth routes
    if (pathname === '/api/pin' || pathname === '/api/biometric/gate') {
      const lockStatus = isLockedOut(clientIP)
      if (lockStatus.locked) {
        return NextResponse.json(
          {
            error: 'Account temporarily locked',
            reason: 'Too many failed attempts',
            locked: true,
            lockedUntil: lockStatus.lockedUntil,
            lockoutLevel: lockStatus.lockoutLevel,
            remainingMs: lockStatus.remainingMs,
          },
          { status: 429 }
        )
      }
    }
  }

  // Threat 3 + 5: Add security headers.
  // IMPORTANT: Use SAMEORIGIN (not DENY) for X-Frame-Options so the preview
  // panel iframe can embed the app. CSP frame-ancestors allows the preview
  // host. In production these would be tightened to the real merchant domain.
  // §PAGE-SCOPE: headers are applied to /api responses only — exactly the
  // scope they had before the §AUTH-GATE widened the matcher to '/'.
  // Page responses keep their previous header set (no behavioral change for
  // the HTML shell or preview embedding).
  const response = NextResponse.next()

  if (pathname.startsWith('/api/')) {
    // HSTS (Threat 3: Strict HTTPS Transport Security)
    response.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload')
    response.headers.set('X-Content-Type-Options', 'nosniff')
    response.headers.set('X-Frame-Options', 'SAMEORIGIN')
    response.headers.set(
      'Content-Security-Policy',
      "frame-ancestors 'self' https://*.space-z.ai http://*.space-z.ai https://preview-chat-*.space-z.ai http://preview-chat-*.space-z.ai"
    )
    response.headers.set('X-XSS-Protection', '1; mode=block')
    response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin')
    response.headers.set('Permissions-Policy', 'geolocation=(self), camera=(), microphone=(self)')
  }

  return response
}

export const config = {
  // '/' (the app page) is matched for the §AUTH-GATE; /api/* keeps the
  // security-header + IP/lockout behavior it always had. /login is a public
  // page and needs no middleware.
  matcher: ['/api/:path*', '/'],
}
