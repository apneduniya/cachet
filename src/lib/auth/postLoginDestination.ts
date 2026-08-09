import { eq } from "drizzle-orm";
import { cookies } from "next/headers";
import { getDb } from "../../db";
import { claim, member, organization, user } from "../../db/schema";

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
 * there's exactly one (skips a pointless extra click for the common case);
 * for 2+, `user.lastOrgId` (set by the /orgs/[orgSlug] layout whenever it
 * changes -- durable across devices/cookie clears) sends them back to
 * whichever org they were last actually in. Falls back to the
 * `cachet_last_org` cookie (set by proxy.ts on every /orgs/<slug> page visit)
 * for a user who hasn't visited an org since lastOrgId was introduced, then
 * to the /orgs picker if neither names an org they're still a member of;
 * /album if there are no memberships but there are claims; /orgs (its own
 * empty "create your first org" state) otherwise.
 */
export async function resolvePostLoginDestination(userId: string): Promise<string> {
  const db = getDb();
  const [orgs, [me]] = await Promise.all([
    db
      .select({ id: organization.id, slug: organization.slug })
      .from(member)
      .innerJoin(organization, eq(organization.id, member.organizationId))
      .where(eq(member.userId, userId)),
    db.select({ lastOrgId: user.lastOrgId }).from(user).where(eq(user.id, userId)).limit(1),
  ]);

  if (orgs.length === 1) return `/orgs/${orgs[0].slug}/events`;
  if (orgs.length >= 2) {
    const lastOrgFromDb = me?.lastOrgId ? orgs.find((o) => o.id === me.lastOrgId) : undefined;
    if (lastOrgFromDb) return `/orgs/${lastOrgFromDb.slug}/events`;

    const lastOrgSlug = (await cookies()).get("cachet_last_org")?.value;
    if (lastOrgSlug && orgs.some((o) => o.slug === lastOrgSlug)) return `/orgs/${lastOrgSlug}/events`;
    return "/orgs";
  }

  const [anyClaim] = await db.select({ id: claim.id }).from(claim).where(eq(claim.userId, userId)).limit(1);
  return anyClaim ? "/album" : "/orgs";
}
