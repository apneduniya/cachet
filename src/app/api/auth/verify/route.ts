import { NextResponse, type NextRequest } from "next/server";
import { auth } from "../../../../lib/auth/betterAuth";
import { isSafeRedirectPath, resolvePostLoginDestination } from "../../../../lib/auth/postLoginDestination";

/**
 * Repurposed from "verify the login token" (now Better Auth's own
 * /api/auth/magic-link/verify) into "decide where a freshly-authenticated
 * user lands" -- reached via that endpoint's `callbackURL`, which the login
 * form points here (see LoginForm.tsx), optionally carrying a `next` param
 * for a deep-link redirect that was interrupted by an auth gate.
 */
export async function GET(request: NextRequest) {
  const result = await auth.api.getSession({ headers: request.headers });
  if (!result?.user) {
    console.warn("[auth] sign-in verify failed: no session (invalid or expired link)");
    return NextResponse.redirect(new URL("/login?error=invalid_or_expired", request.url));
  }

  console.log(`[auth] sign-in verified for user ${result.user.id}`);

  const requestedNext = request.nextUrl.searchParams.get("next");
  if (requestedNext && isSafeRedirectPath(requestedNext)) {
    return NextResponse.redirect(new URL(requestedNext, request.url));
  }

  const destination = await resolvePostLoginDestination(result.user.id);
  return NextResponse.redirect(new URL(destination, request.url));
}
