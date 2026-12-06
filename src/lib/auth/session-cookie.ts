/**
 * §SESSION-COOKIE: Single source of truth for the session cookie name.
 *
 * This module is deliberately EDGE-SAFE: no Prisma, no next/headers, no
 * Node-only APIs — just a plain string export. It is imported by:
 *   - src/middleware.ts        (Edge runtime — §AUTH-GATE on page loads)
 *   - src/lib/auth/session.ts  (Node runtime — cookie set / clear / read)
 *   - src/lib/db.ts            (Node runtime — getCurrentBusiness JOIN)
 *
 * Previously the name was duplicated in three files with "must match"
 * comments; the shared constant removes that drift risk (and the
 * db.ts ↔ auth/session.ts import cycle that prevented direct sharing).
 *
 * If the name ever changes here, all existing sessions are invalidated.
 */
export const SESSION_COOKIE = 'bizledger_session'
