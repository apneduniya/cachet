import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "../../../../../../db";
import { assertOrgMembership, resolveOrgBySlug, withSession } from "../../../../../../lib/auth/requireMembership";
import { LastOrganizerError, MembershipNotFoundError, removeMember, updateMemberRole } from "../../../../../../lib/orgs/membershipService";

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ orgSlug: string; userId: string }> }) {
  const { orgSlug, userId } = await params;
  return withSession(async (session) => {
    const db = getDb();
    const org = await resolveOrgBySlug(orgSlug);
    if (!org) return NextResponse.json({ error: "Organization not found" }, { status: 404 });
    await assertOrgMembership(session, org.id, "organizer");

    const body = (await request.json().catch(() => null)) as { role?: unknown } | null;
    const role = body?.role;
    if (role !== "member" && role !== "organizer") {
      return NextResponse.json({ error: 'role must be "member" or "organizer"' }, { status: 400 });
    }

    try {
      await updateMemberRole(db, org.id, userId, role);
    } catch (err) {
      if (err instanceof LastOrganizerError) return NextResponse.json({ error: err.message }, { status: 409 });
      if (err instanceof MembershipNotFoundError) return NextResponse.json({ error: err.message }, { status: 404 });
      throw err;
    }
    return NextResponse.json({ ok: true });
  });
}

export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ orgSlug: string; userId: string }> }) {
  const { orgSlug, userId } = await params;
  return withSession(async (session) => {
    const db = getDb();
    const org = await resolveOrgBySlug(orgSlug);
    if (!org) return NextResponse.json({ error: "Organization not found" }, { status: 404 });
    await assertOrgMembership(session, org.id, "organizer");

    try {
      await removeMember(db, org.id, userId);
    } catch (err) {
      if (err instanceof LastOrganizerError) return NextResponse.json({ error: err.message }, { status: 409 });
      if (err instanceof MembershipNotFoundError) return NextResponse.json({ error: err.message }, { status: 404 });
      throw err;
    }
    return NextResponse.json({ ok: true });
  });
}
