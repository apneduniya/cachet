import { eq } from "drizzle-orm";
import { getDb } from "../../db";
import { claim, member, organization } from "../../db/schema";

// Only a same-origin relative path is safe to redirect to -- rejects
// protocol-relative ("//evil.com", which a browser resolves as
// "https://evil.com") and absolute URLs, so a caller-supplied `next` can
// never turn a redirect into an open redirect. Shared by /api/auth/verify
// (post-magic-link landing) and /login (bouncing an already-authenticated
// visitor) so both trust the exact same vetted check, not two copies that
// could drift.
export function isSafeRedirectPath(path: string): boolean {
  return path.startsWith("/") && !path.startsWith("//") && !path.includes("://");
}

/**
 * Where a signed-in user belongs when they're not chasing a specific `next`
 * deep link -- shared by /api/auth/verify (right after a magic-link/social
 * sign-in) and /login (an already-authenticated visitor landing back on the
 * login page). No global "organizer" role to branch on: sole org's events if
 * there's exactly one (skips a pointless extra click for the common case),
 * the /orgs picker if 2+, /album if there are no memberships but there are
 * claims, and /orgs (with its own empty "create your first org" state)
 * otherwise.
 */
export async function resolvePostLoginDestination(userId: string): Promise<string> {
  const db = getDb();
  const orgs = await db
    .select({ slug: organization.slug })
    .from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(eq(member.userId, userId));

  if (orgs.length === 1) return `/orgs/${orgs[0].slug}/events`;
  if (orgs.length >= 2) return "/orgs";

  const [anyClaim] = await db.select({ id: claim.id }).from(claim).where(eq(claim.userId, userId)).limit(1);
  return anyClaim ? "/album" : "/orgs";
}
