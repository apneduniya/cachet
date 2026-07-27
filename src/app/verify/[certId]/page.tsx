import { eq } from "drizzle-orm";
import Link from "next/link";
import { getDb } from "../../../db";
import { certificate, event, organization, participant } from "../../../db/schema";

export default async function VerifyPage({ params }: { params: Promise<{ certId: string }> }) {
  const { certId } = await params;
  const db = getDb();

  const [row] = await db
    .select({
      certId: certificate.id,
      issuedAt: certificate.issuedAt,
      revokedAt: certificate.revokedAt,
      participantName: participant.name,
      eventName: event.name,
      organizationName: organization.name,
    })
    .from(certificate)
    .innerJoin(participant, eq(participant.id, certificate.participantId))
    .innerJoin(event, eq(event.id, certificate.eventId))
    .innerJoin(organization, eq(organization.id, event.organizationId))
    .where(eq(certificate.id, certId))
    .limit(1);

  return (
    <main className="mx-auto max-w-lg px-4 py-16">
      {!row ? (
        <div className="rounded-md border border-red-200 bg-red-50 p-6">
          <h1 className="text-lg font-semibold text-red-800">Not found</h1>
          <p className="mt-1 text-sm text-red-700">No certificate matches this ID.</p>
        </div>
      ) : row.revokedAt ? (
        <div className="rounded-md border border-amber-200 bg-amber-50 p-6">
          <h1 className="text-lg font-semibold text-amber-800">Revoked</h1>
          <p className="mt-1 text-sm text-amber-700">
            This certificate was issued but has since been revoked by the issuer. The PDF may still exist elsewhere
            but is no longer considered valid.
          </p>
        </div>
      ) : (
        <div className="rounded-md border border-green-200 bg-green-50 p-6">
          <h1 className="text-lg font-semibold text-green-800">Valid certificate</h1>
          <dl className="mt-4 flex flex-col gap-2 text-sm text-gray-700">
            <div>
              <dt className="font-medium">Issued to</dt>
              <dd>{row.participantName}</dd>
            </div>
            <div>
              <dt className="font-medium">For</dt>
              <dd>{row.eventName}</dd>
            </div>
            <div>
              <dt className="font-medium">Issued by</dt>
              <dd>{row.organizationName}</dd>
            </div>
            <div>
              <dt className="font-medium">Issued on</dt>
              <dd>{row.issuedAt.toDateString()}</dd>
            </div>
            <div>
              <dt className="font-medium">Certificate ID</dt>
              <dd className="font-mono text-xs">{row.certId}</dd>
            </div>
          </dl>
          <p className="mt-4 text-xs text-gray-500">
            This page confirms the certificate as recorded by the issuer. The PDF itself also carries this same
            information embedded in the file, so it can be verified even without this website.
          </p>
        </div>
      )}
      <p className="mt-4 text-xs text-gray-500">
        Have a certificate PDF instead of an ID? <Link href="/verify" className="underline">Upload it here.</Link>
      </p>
    </main>
  );
}
