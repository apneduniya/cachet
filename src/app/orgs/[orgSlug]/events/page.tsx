import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { getDb } from "../../../../db";
import { event } from "../../../../db/schema";
import { hasOrgMembership, requireSession, resolveOrgBySlug } from "../../../../lib/auth/requireMembership";
import { LogoutButton } from "../../LogoutButton";
import { NewEventForm } from "./NewEventForm";

export const dynamic = "force-dynamic";

export default async function OrgEventsPage({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  const session = await requireSession().catch(() => null);
  if (!session) redirect(`/login?next=/orgs/${orgSlug}/events`);

  const db = getDb();
  const org = await resolveOrgBySlug(orgSlug);
  // Same 404 for "no such org" and "org exists but you're not a member" --
  // deliberately indistinguishable, same reasoning as withOrgMembership.
  if (!org || !(await hasOrgMembership(session.userId, org.id, "member"))) notFound();

  const events = await db.select().from(event).where(eq(event.organizationId, org.id)).orderBy(event.createdAt);

  return (
    <main className="mx-auto max-w-2xl px-4 py-10">
      <div className="flex items-start justify-between gap-4">
        <div>
          <Link href="/orgs" className="text-xs text-gray-500 underline">
            ← All organizations
          </Link>
          <h1 className="text-2xl font-semibold">{org.name} — Events</h1>
          <Link href={`/orgs/${orgSlug}/members`} className="text-xs text-gray-500 underline">
            Members
          </Link>
        </div>
        <LogoutButton />
      </div>

      <div className="mt-6">
        <NewEventForm orgSlug={orgSlug} />
      </div>

      <ul className="mt-8 flex flex-col gap-3">
        {events.map((e) => (
          <li key={e.id}>
            <Link href={`/orgs/${orgSlug}/events/${e.id}`} className="block rounded-md border border-gray-200 p-4 hover:bg-gray-50">
              <p className="font-medium">{e.name}</p>
              <p className="text-xs text-gray-500">
                {e.templateImageKey ? "Template configured" : "No template yet"}
                {e.dryRunApprovedAt ? " · Dry run approved" : ""}
              </p>
            </Link>
          </li>
        ))}
        {events.length === 0 && <p className="text-sm text-gray-500">No events yet.</p>}
      </ul>
    </main>
  );
}
