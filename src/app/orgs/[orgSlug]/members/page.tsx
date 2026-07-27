import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "../../../../db";
import { membership, organizationInvite, user } from "../../../../db/schema";
import { hasOrgMembership, requireSession, resolveOrgBySlug } from "../../../../lib/auth/requireMembership";
import { InviteMemberForm } from "./InviteMemberForm";
import { MemberRow } from "./MemberRow";
import { PendingInviteRow } from "./PendingInviteRow";

export const dynamic = "force-dynamic";

export default async function MembersPage({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  const session = await requireSession().catch(() => null);
  if (!session) redirect(`/login?next=/orgs/${orgSlug}/members`);

  const db = getDb();
  const org = await resolveOrgBySlug(orgSlug);
  if (!org || !(await hasOrgMembership(session.userId, org.id, "member"))) notFound();

  const isOrganizer = await hasOrgMembership(session.userId, org.id, "organizer");

  const members = await db
    .select({ userId: user.id, email: user.email, role: membership.role })
    .from(membership)
    .innerJoin(user, eq(user.id, membership.userId))
    .where(eq(membership.organizationId, org.id))
    .orderBy(user.email);

  const pendingInvites = isOrganizer
    ? await db
        .select({
          id: organizationInvite.id,
          email: organizationInvite.email,
          role: organizationInvite.role,
        })
        .from(organizationInvite)
        .where(
          and(
            eq(organizationInvite.organizationId, org.id),
            isNull(organizationInvite.acceptedAt),
            isNull(organizationInvite.revokedAt)
          )
        )
        .orderBy(organizationInvite.createdAt)
    : [];

  return (
    <main className="mx-auto max-w-2xl px-4 py-10">
      <Link href={`/orgs/${orgSlug}/events`} className="text-xs text-gray-500 underline">
        ← {org.name}
      </Link>
      <h1 className="mt-1 text-2xl font-semibold">Members</h1>

      {isOrganizer && (
        <div className="mt-6">
          <InviteMemberForm orgSlug={orgSlug} />
        </div>
      )}

      <ul className="mt-8 flex flex-col gap-2">
        {members.map((m) => (
          <MemberRow
            key={m.userId}
            orgSlug={orgSlug}
            userId={m.userId}
            email={m.email}
            role={m.role}
            isSelf={m.userId === session.userId}
            canManage={isOrganizer}
          />
        ))}
      </ul>

      {isOrganizer && pendingInvites.length > 0 && (
        <div className="mt-8">
          <h2 className="text-sm font-medium text-gray-700">Pending invites</h2>
          <ul className="mt-2 flex flex-col gap-2">
            {pendingInvites.map((inv) => (
              <PendingInviteRow key={inv.id} orgSlug={orgSlug} inviteId={inv.id} email={inv.email} role={inv.role} />
            ))}
          </ul>
        </div>
      )}
    </main>
  );
}
