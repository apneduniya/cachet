import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { eq, sql } from "drizzle-orm";
import { getDb } from "../../db";
import { certificate, claim, event, organization, participant, stamp } from "../../db/schema";
import { auth } from "../../lib/auth/betterAuth";

// Per-user, session-scoped page -- same reasoning as /orgs and the organizer
// pages. Beyond the correctness point (a prerendered album would bake one
// user's claims into a static payload), `next build` cannot render this at
// all: `auth.api` is a lazy Proxy whose first property access constructs the
// Better Auth instance, which calls getDb() and throws "Missing required env
// var: DATABASE_URL". That member access happens while evaluating the
// getSession() call target, i.e. BEFORE the `await headers()` argument that
// would otherwise bail out to dynamic rendering -- so the build fails
// outright instead of degrading.
export const dynamic = "force-dynamic";

export default async function AlbumPage() {
  // Uniform auth check with organizer pages now (auth.api.getSession) --
  // this used to read the session cookie directly, bypassing
  // requireMembership.ts entirely, which would have broken the moment the
  // old JWT session.ts was removed. Claim-derived and organizer-derived
  // sessions are structurally identical to Better Auth, so one check works
  // for both.
  const result = await auth.api.getSession({ headers: await headers() });
  if (!result?.user) redirect("/login?next=/album");
  const session = { userId: result.user.id };

  const db = getDb();
  const rows = await db
    .select({
      claimedAt: claim.claimedAt,
      published: claim.published,
      participantName: participant.name,
      eventName: event.name,
      organizationName: organization.name,
      stampLabel: stamp.label,
      certificateId: certificate.id,
    })
    .from(claim)
    .innerJoin(participant, eq(participant.id, claim.participantId))
    .innerJoin(event, eq(event.id, participant.eventId))
    .innerJoin(organization, eq(organization.id, event.organizationId))
    .leftJoin(certificate, eq(certificate.participantId, participant.id))
    .leftJoin(stamp, eq(stamp.id, participant.stampId))
    .where(sql`${claim.userId} = ${session.userId}`)
    .orderBy(sql`${claim.claimedAt} desc`);

  return (
    <main className="mx-auto max-w-2xl px-4 py-10">
      <h1 className="text-2xl font-semibold">Your Album</h1>
      <p className="mt-1 text-sm text-gray-500">
        Unlisted by default — a public profile page and sharing controls are coming later.
      </p>

      {rows.length === 0 ? (
        <p className="mt-8 text-sm text-gray-500">No certificates claimed yet.</p>
      ) : (
        <ul className="mt-8 flex flex-col gap-3">
          {rows.map((r) => (
            <li key={r.certificateId} className="rounded-md border border-gray-200 p-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="font-medium">{r.eventName}</p>
                  <p className="text-sm text-gray-500">
                    {r.organizationName} {r.stampLabel ? `· ${r.stampLabel}` : ""}
                  </p>
                </div>
                {r.certificateId && (
                  <a
                    href={`/api/certificates/${r.certificateId}/download`}
                    className="text-sm font-medium text-gray-900 underline"
                  >
                    Download
                  </a>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
