import { NextResponse, type NextRequest } from "next/server";
import { ClaimSessionMintFailedError, verifyClaimToken } from "../../../../lib/claims/service";

export async function GET(request: NextRequest) {
  const token = request.nextUrl.searchParams.get("token");
  if (!token) return NextResponse.redirect(new URL("/login?error=missing_token", request.url));

  let result;
  try {
    result = await verifyClaimToken(token);
  } catch (err) {
    if (err instanceof ClaimSessionMintFailedError) {
      console.error("[claim/verify] claim linked but session mint failed:", err.cause);
      // The claim itself is already linked and durable; only the automatic
      // sign-in failed. A normal login (any device, any time) reaches the
      // same account and resolvePostLoginDestination sends them to /album.
      return NextResponse.redirect(new URL("/login?error=session_failed", request.url));
    }
    console.error("[claim/verify] unexpected error verifying claim:", err);
    return NextResponse.redirect(new URL("/login?error=verification_failed", request.url));
  }
  if (!result) return NextResponse.redirect(new URL("/login?error=invalid_or_expired", request.url));

  const response = NextResponse.redirect(new URL("/album", request.url));
  response.headers.set("set-cookie", result.sessionCookie);
  return response;
}
