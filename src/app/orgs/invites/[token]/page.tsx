import { getDb } from "../../../../db";
import { requireSession } from "../../../../lib/auth/requireMembership";
import { previewOrgInvite } from "../../../../lib/orgs/inviteService";
import { AcceptInviteButton } from "./AcceptInviteButton";

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const db = getDb();
  const invite = await previewOrgInvite(db, token);
  const session = await requireSession().catch(() => null);

  if (!invite || !invite.valid) {
    return (
      <main className="mx-auto max-w-lg px-4 py-16">
        <div className="rounded-md border border-red-200 bg-red-50 p-6">
          <h1 className="text-lg font-semibold text-red-800">Invalid invite</h1>
          <p className="mt-1 text-sm text-red-700">This invite link is invalid or has expired.</p>
        </div>
      </main>
    );
  }

  const currentEmail = session?.email;
  const mismatch = !!currentEmail && currentEmail.toLowerCase() !== invite.invitedEmail.toLowerCase();

  return (
    <main className="mx-auto max-w-lg px-4 py-16">
      <div className="rounded-md border border-gray-200 p-6">
        <h1 className="text-lg font-semibold text-gray-900">You&rsquo;re invited</h1>
        <p className="mt-1 text-sm text-gray-700">
          Join <span className="font-medium">{invite.organizationName}</span> as{" "}
          <span className="font-medium">{invite.role === "organizer" ? "an organizer" : "a member"}</span>.
        </p>

        {mismatch ? (
          <p className="mt-4 rounded-md bg-amber-50 p-3 text-sm text-amber-800">
            This invite is for <span className="font-medium">{invite.invitedEmail}</span>, but you&rsquo;re signed in
            as <span className="font-medium">{currentEmail}</span>. Log out first, or forward this link to{" "}
            {invite.invitedEmail} so they can accept it themselves.
          </p>
        ) : (
          <div className="mt-4">
            <AcceptInviteButton token={token} />
          </div>
        )}
      </div>
    </main>
  );
}
