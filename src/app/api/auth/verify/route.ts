import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { verifyLoginToken } from "../../../../lib/auth/service";
import { setSessionCookie } from "../../../../lib/auth/session";

export async function GET(request: NextRequest) {
  const token = request.nextUrl.searchParams.get("token");
  if (!token) return NextResponse.redirect(new URL("/login?error=missing_token", request.url));

  const result = await verifyLoginToken(token);
  if (!result) return NextResponse.redirect(new URL("/login?error=invalid_or_expired", request.url));

  setSessionCookie(await cookies(), result.sessionToken);

  const destination = result.payload.role === "organizer" ? "/events" : "/album";
  return NextResponse.redirect(new URL(destination, request.url));
}
