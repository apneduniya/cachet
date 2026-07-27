import { eq } from "drizzle-orm";
import { notFound, redirect } from "next/navigation";
import { getDb } from "../../../../../db";
import { event } from "../../../../../db/schema";
import { hasOrgMembership, requireSession, resolveOrgBySlug } from "../../../../../lib/auth/requireMembership";
import { EventWorkspace } from "./EventWorkspace";

export default async function EventDetailPage({ params }: { params: Promise<{ orgSlug: string; id: string }> }) {
  const { orgSlug, id } = await params;
  const session = await requireSession().catch(() => null);
  if (!session) redirect(`/login?next=/orgs/${orgSlug}/events/${id}`);

  const db = getDb();
  const org = await resolveOrgBySlug(orgSlug);
  if (!org) notFound();

  const [evt] = await db.select().from(event).where(eq(event.id, id)).limit(1);
  // Checks the event actually belongs to the org resolved from the URL's
  // orgSlug -- not just "does this event exist somewhere". Same 404 for
  // "doesn't exist", "belongs to a different org", and "you're not a member"
  // -- deliberately indistinguishable.
  if (!evt || evt.organizationId !== org.id) notFound();
  if (!(await hasOrgMembership(session.userId, org.id, "member"))) notFound();

  return (
    <main className="mx-auto max-w-3xl px-4 py-10">
      <h1 className="text-2xl font-semibold">{evt.name}</h1>
      <EventWorkspace
        eventId={evt.id}
        templateImageKey={evt.templateImageKey}
        templatePageWidthPt={evt.templatePageWidthPt}
        templatePageHeightPt={evt.templatePageHeightPt}
        templateFields={evt.templateFields as unknown as StoredField[]}
        dryRunApproved={!!evt.dryRunApprovedAt}
      />
    </main>
  );
}

export interface StoredField {
  key: string;
  xPt: number;
  yPt: number;
  fontSizePt: number;
  font: string;
}
