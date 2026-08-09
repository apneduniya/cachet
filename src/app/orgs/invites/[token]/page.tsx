import { redirect } from "next/navigation";
import { requireSession } from "../../../../lib/auth/requireMembership";
import { INVITE_STATUS_MESSAGES, previewOrgInvite } from "../../../../lib/auth/organizationCustomLogic";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { ConfirmDeclineCard } from "./ConfirmDeclineCard";
import { InviteMismatchCard } from "./InviteMismatchCard";

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const invite = await previewOrgInvite(token);

  // Not found -- no session check at all, an invite that never existed
  // doesn't depend on who's looking at it.
  if (!invite) return <StatusCard message={INVITE_STATUS_MESSAGES.not_found} />;

  // Already decided (expired/accepted/declined/revoked/canceled/unavailable)
  // -- still no session check, for the same reason.
  if (invite.status !== "pending") {
    return <StatusCard message={INVITE_STATUS_MESSAGES[invite.status]} />;
  }

  // Only for a genuinely still-actionable invite does a session matter.
  // Anonymous -- send through the normal login flow, landing right back
  // here afterward. Zero new plumbing: LoginForm's callbackURL already
  // threads an arbitrary `next` through /api/auth/verify's
  // isSafeRedirectPath check.
  const session = await requireSession().catch(() => null);
  if (!session) {
    redirect(`/login?next=${encodeURIComponent(`/orgs/invites/${token}`)}`);
  }

  const mismatch = session.email.toLowerCase() !== invite.invitedEmail.toLowerCase();

  return (
    <main className="mx-auto max-w-lg px-4 py-16">
      {mismatch ? (
        <InviteMismatchCard invitedEmail={invite.invitedEmail} currentEmail={session.email} token={token} />
      ) : (
        <ConfirmDeclineCard token={token} organizationName={invite.organizationName} role={invite.role} />
      )}
    </main>
  );
}

function StatusCard({ message }: { message: string }) {
  return (
    <main className="mx-auto max-w-lg px-4 py-16">
      <Alert variant="destructive">
        <AlertTitle>This invite isn&rsquo;t available</AlertTitle>
        <AlertDescription>{message}</AlertDescription>
      </Alert>
    </main>
  );
}
