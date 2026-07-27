import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { clearSessionCookie } from "../../../../lib/auth/session";

// No session check on purpose: clearing an already-absent or already-invalid
// session cookie is a harmless no-op, and requiring a valid session to log
// out would be actively wrong -- someone with an expired/tampered cookie
// should still be able to get a clean slate. Only POST is exported, so a
// GET (e.g. from a forced <img>/<a> tag) gets Next's default 405; combined
// with the session cookie's sameSite: "lax", a cross-site POST also arrives
// without the cookie, so there's no forced-logout CSRF vector either.
export async function POST() {
  clearSessionCookie(await cookies());
  return NextResponse.json({ ok: true });
}
