import { NextResponse, type NextRequest } from "next/server";
import { verifyClaimToken } from "../../../../lib/claims/service";

export async function GET(request: NextRequest) {
  const token = request.nextUrl.searchParams.get("token");
  if (!token) return NextResponse.redirect(new URL("/login?error=missing_token", request.url));

  const result = await verifyClaimToken(token);
  if (!result) return NextResponse.redirect(new URL("/login?error=invalid_or_expired", request.url));

  const response = NextResponse.redirect(new URL("/album", request.url));
  response.headers.set("set-cookie", result.sessionCookie);
  return response;
}
