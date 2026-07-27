import Link from "next/link";
import { eq } from "drizzle-orm";
import { getDb } from "../../db";
import { event } from "../../db/schema";
import { getOrCreateDefaultOrganization } from "../../lib/org";
import { LogoutButton } from "./LogoutButton";
import { NewEventForm } from "./NewEventForm";

// Without this, `next build` prerenders this list once at build time (no
// dynamic route segment here to force per-request rendering the way
// /events/[id] gets it automatically) -- newly created events would never
// appear in production without a full redeploy. Verified against
// node_modules/next/dist/docs/01-app/02-guides/caching-without-cache-components.md;
// still the correct API since this project doesn't enable Cache Components.
export const dynamic = "force-dynamic";

export default async function EventsPage() {
  const db = getDb();
  const org = await getOrCreateDefaultOrganization(db);
  const events = await db.select().from(event).where(eq(event.organizationId, org.id)).orderBy(event.createdAt);

  return (
    <main className="mx-auto max-w-2xl px-4 py-10">
      <div className="flex items-start justify-between gap-4">
        <h1 className="text-2xl font-semibold">{org.name} — Events</h1>
        <LogoutButton />
      </div>

      <div className="mt-6">
        <NewEventForm />
      </div>

      <ul className="mt-8 flex flex-col gap-3">
        {events.map((e) => (
          <li key={e.id}>
            <Link href={`/events/${e.id}`} className="block rounded-md border border-gray-200 p-4 hover:bg-gray-50">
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
