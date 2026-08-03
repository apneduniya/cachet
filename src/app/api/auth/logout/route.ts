import { NextResponse } from "next/server";
import { auth } from "../../../../lib/auth/betterAuth";

// Kept at this stable path so LogoutButton.tsx needs no changes -- delegates
// to Better Auth's own /sign-out, forwarding its response so the session
// cookie is cleared with the exact attributes it was set with (asResponse
// gives the real Set-Cookie header rather than us reconstructing one by
// hand). No pre-check for an existing session: signing out an
// already-absent/invalid session is still a harmless no-op, same reasoning
// as the hand-rolled route this replaces.
export async function POST(request: Request) {
  const response = await auth.api.signOut({ headers: request.headers, asResponse: true });
  const setCookie = response.headers.get("set-cookie");
  const nextResponse = NextResponse.json({ ok: true });
  if (setCookie) nextResponse.headers.set("set-cookie", setCookie);
  return nextResponse;
}
