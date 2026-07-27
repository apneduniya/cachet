import Link from "next/link";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { getDb } from "../../db";
import { membership, organization } from "../../db/schema";
import { requireSession } from "../../lib/auth/requireMembership";
import { LogoutButton } from "./LogoutButton";
import { NewOrgForm } from "./NewOrgForm";

// Without this, `next build` prerenders this list once at build time --
// newly created orgs would never appear without a full redeploy. Same
// reasoning as the old /events page this replaces.
export const dynamic = "force-dynamic";

export default async function OrgsPage() {
  const session = await requireSession().catch(() => null);
  if (!session) redirect("/login?next=/orgs");

  const db = getDb();
  const orgs = await db
    .select({ id: organization.id, name: organization.name, slug: organization.slug, role: membership.role })
    .from(membership)
    .innerJoin(organization, eq(organization.id, membership.organizationId))
    .where(eq(membership.userId, session.userId))
    .orderBy(organization.name);

  return (
    <main className="mx-auto max-w-2xl px-4 py-10">
      <div className="flex items-start justify-between gap-4">
        <h1 className="text-2xl font-semibold">Your organizations</h1>
        <LogoutButton />
      </div>

      <div className="mt-6">
        <NewOrgForm />
      </div>

      <ul className="mt-8 flex flex-col gap-3">
        {orgs.map((o) => (
          <li key={o.id}>
            <Link href={`/orgs/${o.slug}/events`} className="block rounded-md border border-gray-200 p-4 hover:bg-gray-50">
              <p className="font-medium">{o.name}</p>
              <p className="text-xs text-gray-500">{o.role === "organizer" ? "Organizer" : "Member"}</p>
            </Link>
          </li>
        ))}
        {orgs.length === 0 && (
          <p className="text-sm text-gray-500">You&rsquo;re not part of any organization yet — create one above.</p>
        )}
      </ul>
    </main>
  );
}
