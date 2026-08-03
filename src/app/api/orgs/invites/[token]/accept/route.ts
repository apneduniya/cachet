import { NextResponse } from "next/server";
import { requireSession } from "../../../../../../lib/auth/requireMembership";
import {
  acceptOrgInvite,
  INVITE_STATUS_MESSAGES,
  terminalStatusMessage,
  SessionMintFailedError,
} from "../../../../../../lib/auth/organizationCustomLogic";

export async function POST(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  // Hard-required now (unlike the old best-effort check) -- this is the
  // actual mechanism that ends anonymous one-click accept. By the time this
  // can succeed, the caller must already be authenticated, which (per the
  // redesigned page flow) only happens after a normal login round-trip.
  const session = await requireSession().catch(() => null);
  if (!session) return NextResponse.json({ error: "Session required." }, { status: 401 });

  let result;
  try {
    result = await acceptOrgInvite(token, session.email);
  } catch (err) {
    if (err instanceof SessionMintFailedError) {
      console.error("[accept-invite] membership granted but session mint failed:", err.cause);
      // The caller already had a valid session for this exact email (session
      // is required above, and acceptOrgInvite only reaches the mint step
      // once currentSessionEmail matches the invite's email), so their
      // existing session cookie still authenticates them as the new member
      // -- no need to fail the request over a redundant re-mint.
      return NextResponse.json({ organizationSlug: err.organizationSlug });
    }
    console.error("[accept-invite] unexpected error accepting invite:", err);
    return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }

  if (result.status === "email_mismatch") {
    return NextResponse.json(
      { error: `This invite is for ${result.invitedEmail}, but you're signed in as a different account.`, invitedEmail: result.invitedEmail },
      { status: 409 }
    );
  }
  if (result.status === "not_found") {
    return NextResponse.json({ error: INVITE_STATUS_MESSAGES.not_found }, { status: 404 });
  }
  if (result.status !== "accepted") {
    // Every remaining non-success status is "existed, no longer actionable".
    return NextResponse.json({ error: terminalStatusMessage(result.status) }, { status: 410 });
  }

  const nextResponse = NextResponse.json({ organizationSlug: result.organizationSlug });
  nextResponse.headers.set("set-cookie", result.sessionCookie);
  return nextResponse;
}
