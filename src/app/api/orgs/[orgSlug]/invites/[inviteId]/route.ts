import { and, eq, isNull, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "../../../../../../db";
import { organizationInvite } from "../../../../../../db/schema";
import { assertOrgMembership, resolveOrgBySlug, withSession } from "../../../../../../lib/auth/requireMembership";

export async function DELETE(_request: Request, { params }: { params: Promise<{ orgSlug: string; inviteId: string }> }) {
  const { orgSlug, inviteId } = await params;
  return withSession(async (session) => {
    const db = getDb();
    const org = await resolveOrgBySlug(orgSlug);
    if (!org) return NextResponse.json({ error: "Organization not found" }, { status: 404 });
    await assertOrgMembership(session, org.id, "organizer");

    // isNull(revokedAt) both makes this idempotent-safe against a double
    // revoke and, combined with checking .returning() below, lets a
    // nonexistent/foreign/already-revoked inviteId report that nothing
    // happened instead of a blanket 200 with no signal either way.
    const [revoked] = await db
      .update(organizationInvite)
      .set({ revokedAt: sql`now()` })
      .where(and(eq(organizationInvite.id, inviteId), eq(organizationInvite.organizationId, org.id), isNull(organizationInvite.revokedAt)))
      .returning({ id: organizationInvite.id });

    if (!revoked) return NextResponse.json({ error: "Invite not found or already revoked" }, { status: 404 });

    return NextResponse.json({ ok: true });
  });
}
