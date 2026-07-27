import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { verifyClaimToken } from "../../../../lib/claims/service";
import { setSessionCookie } from "../../../../lib/auth/session";

export async function GET(request: NextRequest) {
  const token = request.nextUrl.searchParams.get("token");
  if (!token) return NextResponse.redirect(new URL("/login?error=missing_token", request.url));

  const result = await verifyClaimToken(token);
  if (!result) return NextResponse.redirect(new URL("/login?error=invalid_or_expired", request.url));

  setSessionCookie(await cookies(), result.sessionToken);

  return NextResponse.redirect(new URL("/album", request.url));
}
