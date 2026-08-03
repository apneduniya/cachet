import { NextResponse } from "next/server";
import { requireSession } from "../../../../../../lib/auth/requireMembership";
import { acceptOrgInvite } from "../../../../../../lib/auth/organizationCustomLogic";

export async function POST(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  // Unlike withSession, a session is NOT required here -- accepting an
  // invite for a brand-new email has no existing session at all, and that's
  // the normal case, not an error.
  const session = await requireSession().catch(() => null);

  const result = await acceptOrgInvite(token, session?.email ?? null);

  if (result.status === "invalid_or_expired") {
    return NextResponse.json({ error: "This invite link is invalid or has expired." }, { status: 400 });
  }
  if (result.status === "email_mismatch") {
    return NextResponse.json(
      { error: `This invite is for ${result.invitedEmail}, but you're signed in as a different account.`, invitedEmail: result.invitedEmail },
      { status: 409 }
    );
  }

  const nextResponse = NextResponse.json({ organizationSlug: result.organizationSlug });
  nextResponse.headers.set("set-cookie", result.sessionCookie);
  return nextResponse;
}
