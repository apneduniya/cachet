import { NextResponse } from "next/server";
import { requireSession } from "../../../../../../lib/auth/requireMembership";
import { declineOrgInvite, INVITE_STATUS_MESSAGES, terminalStatusMessage } from "../../../../../../lib/auth/organizationCustomLogic";
import { resolvePostLoginDestination } from "../../../../../../lib/auth/postLoginDestination";

export async function POST(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const session = await requireSession().catch(() => null);
  if (!session) return NextResponse.json({ error: "Session required." }, { status: 401 });

  const result = await declineOrgInvite(token, session.email);

  if (result.status === "email_mismatch") {
    return NextResponse.json(
      { error: `This invite is for ${result.invitedEmail}, but you're signed in as a different account.`, invitedEmail: result.invitedEmail },
      { status: 409 }
    );
  }
  if (result.status === "not_found") {
    return NextResponse.json({ error: INVITE_STATUS_MESSAGES.not_found }, { status: 404 });
  }
  if (result.status !== "declined") {
    return NextResponse.json({ error: terminalStatusMessage(result.status) }, { status: 410 });
  }

  // The exact reuse requested: "check whether they have any org... select
  // the one they've recently been active on... or the create-org gate" is
  // precisely what resolvePostLoginDestination already computes -- including
  // landing a 0-org user back on /orgs, which now means Feature 1's forced
  // gate, with zero duplicated branching logic here.
  return NextResponse.json({ ok: true, redirectTo: await resolvePostLoginDestination(session.userId) });
}
