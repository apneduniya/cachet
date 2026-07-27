import { and, eq, sql } from "drizzle-orm";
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

    await db
      .update(organizationInvite)
      .set({ revokedAt: sql`now()` })
      .where(and(eq(organizationInvite.id, inviteId), eq(organizationInvite.organizationId, org.id)));

    return NextResponse.json({ ok: true });
  });
}
