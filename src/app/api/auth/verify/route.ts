import { eq } from "drizzle-orm";
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "../../../../db";
import { claim, member, organization } from "../../../../db/schema";
import { auth } from "../../../../lib/auth/betterAuth";

// Only a same-origin relative path is safe to redirect to -- rejects
// protocol-relative ("//evil.com", which a browser resolves as
// "https://evil.com") and absolute URLs, so `next` (echoed back through
// Better Auth's callbackURL) can never turn this into an open redirect.
function isSafeRedirectPath(path: string): boolean {
  return path.startsWith("/") && !path.startsWith("//") && !path.includes("://");
}

/**
 * Repurposed from "verify the login token" (now Better Auth's own
 * /api/auth/magic-link/verify) into "decide where a freshly-authenticated
 * user lands" -- reached via that endpoint's `callbackURL`, which the login
 * form points here (see LoginForm.tsx), optionally carrying a `next` param
 * for a deep-link redirect that was interrupted by an auth gate.
 */
export async function GET(request: NextRequest) {
  const result = await auth.api.getSession({ headers: request.headers });
  if (!result?.user) return NextResponse.redirect(new URL("/login?error=invalid_or_expired", request.url));

  const requestedNext = request.nextUrl.searchParams.get("next");
  if (requestedNext && isSafeRedirectPath(requestedNext)) {
    return NextResponse.redirect(new URL(requestedNext, request.url));
  }

  // No global "organizer" role to branch on -- land directly in the sole
  // org's events if there's exactly one (skips a pointless extra click for
  // the common case), on the /orgs picker if 2+, on /album if there are no
  // memberships but there are claims, and on /orgs (with its own empty
  // "create your first org" state) otherwise.
  const db = getDb();
  const orgs = await db
    .select({ slug: organization.slug })
    .from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(eq(member.userId, result.user.id));

  let destination: string;
  if (orgs.length === 1) {
    destination = `/orgs/${orgs[0].slug}/events`;
  } else if (orgs.length >= 2) {
    destination = "/orgs";
  } else {
    const [anyClaim] = await db.select({ id: claim.id }).from(claim).where(eq(claim.userId, result.user.id)).limit(1);
    destination = anyClaim ? "/album" : "/orgs";
  }

  return NextResponse.redirect(new URL(destination, request.url));
}
