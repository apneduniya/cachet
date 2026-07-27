import { eq } from "drizzle-orm";
import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "../../../../db";
import { claim, membership, organization } from "../../../../db/schema";
import { verifyLoginToken } from "../../../../lib/auth/service";
import { setSessionCookie } from "../../../../lib/auth/session";

export async function GET(request: NextRequest) {
  const token = request.nextUrl.searchParams.get("token");
  if (!token) return NextResponse.redirect(new URL("/login?error=missing_token", request.url));

  const result = await verifyLoginToken(token);
  if (!result) return NextResponse.redirect(new URL("/login?error=invalid_or_expired", request.url));

  setSessionCookie(await cookies(), result.sessionToken);

  // No more global "organizer" role to branch on (see SessionPayload) --
  // land directly in the sole org's events if there's exactly one (skips a
  // pointless extra click for the common case), on the /orgs picker if 2+,
  // on /album if there are no memberships but there are claims, and on /orgs
  // (with its own empty "create your first org" state) otherwise.
  const db = getDb();
  const orgs = await db
    .select({ slug: organization.slug })
    .from(membership)
    .innerJoin(organization, eq(organization.id, membership.organizationId))
    .where(eq(membership.userId, result.payload.userId));

  let destination: string;
  if (orgs.length === 1) {
    destination = `/orgs/${orgs[0].slug}/events`;
  } else if (orgs.length >= 2) {
    destination = "/orgs";
  } else {
    const [anyClaim] = await db.select({ id: claim.id }).from(claim).where(eq(claim.userId, result.payload.userId)).limit(1);
    destination = anyClaim ? "/album" : "/orgs";
  }

  return NextResponse.redirect(new URL(destination, request.url));
}
