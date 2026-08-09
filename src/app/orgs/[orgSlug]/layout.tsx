import { eq } from "drizzle-orm";
import { notFound, redirect } from "next/navigation";
import { getDb } from "../../../db";
import { user } from "../../../db/schema";
import { listUserOrgs, requireSession } from "../../../lib/auth/requireMembership";
import { OrgSidebar } from "./OrgSidebar";

export const dynamic = "force-dynamic";

export default async function OrgLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ orgSlug: string }>;
}) {
  const { orgSlug } = await params;
  const session = await requireSession().catch(() => null);
  if (!session) redirect(`/login?next=/orgs/${orgSlug}/events`);

  const db = getDb();
  const [orgs, [me]] = await Promise.all([
    listUserOrgs(session.userId),
    db.select({ name: user.name, lastOrgId: user.lastOrgId }).from(user).where(eq(user.id, session.userId)).limit(1),
  ]);

  // Same 404 for "no such org" and "org exists but you're not a member" as
  // every page under this layout already does independently -- membership is
  // already the join condition inside listUserOrgs, so a missing match here
  // covers both cases without a separate resolveOrgBySlug + hasOrgMembership
  // round trip. This is a second, parallel check for the sidebar's own chrome
  // (org name, switcher list), not a replacement for each page's own
  // requireSession/hasOrgMembership calls, which stay in place as the real gate.
  const currentOrg = orgs.find((o) => o.slug === orgSlug);
  if (!currentOrg) notFound();

  // Durably record the last org actually visited (see resolvePostLoginDestination),
  // so it survives a device switch or cleared cookies -- only written when it
  // actually changed, since this fires on every navigation under this layout.
  if (me?.lastOrgId !== currentOrg.id) {
    await db.update(user).set({ lastOrgId: currentOrg.id }).where(eq(user.id, session.userId));
  }

  return (
    <OrgSidebar orgs={orgs} currentOrgSlug={orgSlug} user={{ name: me?.name ?? session.email, email: session.email }}>
      {children}
    </OrgSidebar>
  );
}
