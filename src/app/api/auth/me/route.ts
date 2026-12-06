import { NextResponse } from 'next/server'
import { apiError } from '@/lib/api-error'
import { getCurrentUser } from '@/lib/auth/session'

/**
 * GET /api/auth/me
 * Returns the currently authenticated user, or { ok: false } if not logged in.
 * Used by the frontend to check auth state on page load — BEFORE calling
 * protected APIs (login-page pre-check, useCurrentStaffName).
 *
 * §STATUS-PROBE: unauthenticated returns 200 + ok:false (NOT 401). This
 * endpoint exists purely to let the frontend branch on login status; a 401
 * here would itself surface as a console error on every logged-out page
 * load — the exact noise the §AUTH-GATE work removed. Consumers branch on
 * data.ok / data.user, never on res.status.
 */
export async function GET() {
  try {
    const user = await getCurrentUser()
    if (!user) {
      return NextResponse.json({ ok: false, user: null })
    }

    return NextResponse.json({
      ok: true,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        businessId: user.businessId,
      },
    })
  } catch (e) {
    return apiError(e, 'Failed to get user')
  }
}
