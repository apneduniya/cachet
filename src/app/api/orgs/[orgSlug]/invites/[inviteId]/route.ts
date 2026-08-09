import { NextResponse } from "next/server";
import { assertOrgMembership, resolveOrgBySlug, withSession } from "../../../../../../lib/auth/requireMembership";
import { revokeOrgInvite } from "../../../../../../lib/auth/organizationCustomLogic";

export async function DELETE(_request: Request, { params }: { params: Promise<{ orgSlug: string; inviteId: string }> }) {
  const { orgSlug, inviteId } = await params;
  return withSession(async (session) => {
    const org = await resolveOrgBySlug(orgSlug);
    if (!org) return NextResponse.json({ error: "Organization not found" }, { status: 404 });
    await assertOrgMembership(session, org.id, "organizer");

    const revoked = await revokeOrgInvite(org.id, inviteId);
    if (!revoked) return NextResponse.json({ error: "Invite not found or already revoked" }, { status: 404 });

    return NextResponse.json({ ok: true });
  });
}
