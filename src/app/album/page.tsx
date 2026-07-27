import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { eq, sql } from "drizzle-orm";
import { getDb } from "../../db";
import { certificate, claim, event, organization, participant, stamp } from "../../db/schema";
import { SESSION_COOKIE_NAME, verifySessionToken } from "../../lib/auth/session";

export default async function AlbumPage() {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  const session = token ? await verifySessionToken(token) : null;
  if (!session) redirect("/login?next=/album");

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
