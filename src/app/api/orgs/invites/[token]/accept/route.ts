import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getDb } from "../../../../../../db";
import { requireSession } from "../../../../../../lib/auth/requireMembership";
import { setSessionCookie } from "../../../../../../lib/auth/session";
import { acceptOrgInvite } from "../../../../../../lib/orgs/inviteService";

export async function POST(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  // Unlike withSession, a session is NOT required here -- accepting an
  // invite for a brand-new email has no existing session at all, and that's
  // the normal case, not an error.
  const session = await requireSession().catch(() => null);

  const db = getDb();
  const result = await acceptOrgInvite(db, token, session);

  if (result.status === "invalid_or_expired") {
    return NextResponse.json({ error: "This invite link is invalid or has expired." }, { status: 400 });
  }
  if (result.status === "email_mismatch") {
    return NextResponse.json(
      { error: `This invite is for ${result.invitedEmail}, but you're signed in as a different account.`, invitedEmail: result.invitedEmail },
      { status: 409 }
    );
  }

  setSessionCookie(await cookies(), result.sessionToken);
  return NextResponse.json({ organizationSlug: result.organizationSlug });
}
