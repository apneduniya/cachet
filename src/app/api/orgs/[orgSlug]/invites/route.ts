import { NextResponse, type NextRequest } from "next/server";
import { APIError } from "better-auth/api";
import { assertOrgMembership, resolveOrgBySlug, withSession } from "../../../../../lib/auth/requireMembership";
import { AlreadyMemberError, createOrgInvite, type MembershipRole } from "../../../../../lib/auth/organizationCustomLogic";

export async function POST(request: NextRequest, { params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  return withSession(async (session) => {
    const org = await resolveOrgBySlug(orgSlug);
    if (!org) return NextResponse.json({ error: "Organization not found" }, { status: 404 });
    await assertOrgMembership(session, org.id, "organizer");

    const body = (await request.json().catch(() => null)) as { email?: unknown; role?: unknown } | null;
    const email = typeof body?.email === "string" ? body.email : "";
    const role = body?.role as MembershipRole;

    try {
      const { sent } = await createOrgInvite(org.id, org.name, email, role, request.headers);
      return NextResponse.json({ ok: true, sent }, { status: 201 });
    } catch (err) {
      if (err instanceof AlreadyMemberError) return NextResponse.json({ error: err.message }, { status: 409 });
      // The 20/day rolling cap is enforced inside inviteInterceptHook
      // (betterAuth.ts's top-level hooks.before), which throws this exact
      // shape -- it maps directly to Cachet's contract with no remapping.
      if (err instanceof APIError && err.status === "TOO_MANY_REQUESTS") {
        return NextResponse.json({ error: err.body?.message ?? "Too many invites" }, { status: 429 });
      }
      if (err instanceof APIError && err.status === "BAD_REQUEST") {
        return NextResponse.json({ error: err.body?.message ?? "Invalid request" }, { status: 400 });
      }
      throw err;
    }
  });
}
