import { and, eq, gte, sql } from "drizzle-orm";
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "../../../../../db";
import { organizationInvite } from "../../../../../db/schema";
import { assertOrgMembership, resolveOrgBySlug, withSession } from "../../../../../lib/auth/requireMembership";
import { isValidEmailShape } from "../../../../../lib/csv/validate";
import { AlreadyMemberError, createOrgInvite } from "../../../../../lib/orgs/inviteService";

// Cheap insurance, not a feature: an organizer can already invite anyone by
// email through the shared Brevo sender identity, regardless of the
// org-creation gate decision -- this is the more acute of the two abuse
// vectors found during design review.
const MAX_INVITES_PER_ORG_PER_DAY = 20;

export async function POST(request: NextRequest, { params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  return withSession(async (session) => {
    const db = getDb();
    const org = await resolveOrgBySlug(orgSlug);
    if (!org) return NextResponse.json({ error: "Organization not found" }, { status: 404 });
    await assertOrgMembership(session, org.id, "organizer");

    const body = (await request.json().catch(() => null)) as { email?: unknown; role?: unknown } | null;
    const email = typeof body?.email === "string" ? body.email.trim() : "";
    const role = body?.role;
    if (!email || !isValidEmailShape(email)) return NextResponse.json({ error: "A valid email is required" }, { status: 400 });
    if (role !== "member" && role !== "organizer") {
      return NextResponse.json({ error: 'role must be "member" or "organizer"' }, { status: 400 });
    }

    const [{ count: recentInvites }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(organizationInvite)
      .where(and(eq(organizationInvite.organizationId, org.id), gte(organizationInvite.createdAt, sql`now() - interval '24 hours'`)));
    if (recentInvites >= MAX_INVITES_PER_ORG_PER_DAY) {
      return NextResponse.json(
        { error: `This organization has sent ${MAX_INVITES_PER_ORG_PER_DAY} invites in the last 24 hours — try again tomorrow.` },
        { status: 429 }
      );
    }

    let sent: boolean;
    try {
      ({ sent } = await createOrgInvite(db, org.id, email, role, session.userId));
    } catch (err) {
      if (err instanceof AlreadyMemberError) return NextResponse.json({ error: err.message }, { status: 409 });
      throw err;
    }

    return NextResponse.json({ ok: true, sent }, { status: 201 });
  });
}
