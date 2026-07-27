import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "../../../../../db";
import { withOrgMembership } from "../../../../../lib/auth/requireMembership";
import { countPending, DryRunNotApprovedError, generateCertificatesBatch } from "../../../../../lib/certificates/generate";

// One chunk per HTTP call, not the whole event -- Vercel Hobby functions
// default to a ~10s timeout. The client calls this repeatedly until
// `remaining` is 0. Each call is independently idempotent.
const CHUNK_SIZE = 20;

export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id: eventId } = await params;
  return withOrgMembership(eventId, "organizer", async () => {
    const db = getDb();

    try {
      const result = await generateCertificatesBatch(db, eventId, CHUNK_SIZE);
      // `limit` lets the client compute a sane max-iteration circuit breaker
      // without duplicating this constant -- see GenerateSection.runGenerate.
      return NextResponse.json({ ...result, limit: CHUNK_SIZE });
    } catch (err) {
      if (err instanceof DryRunNotApprovedError) {
        // Distinguished from a generic failure: this can happen mid-run if the
        // template/fields/participants changed (and invalidated the approval)
        // while a multi-chunk generate loop was still in flight. The client
        // needs `remaining` to report "N left, re-approve to continue" instead
        // of an ambiguous error that looks like a network blip.
        const remaining = await countPending(db, eventId);
        return NextResponse.json({ error: err.message, code: "DRY_RUN_NOT_APPROVED", remaining }, { status: 409 });
      }
      const message = err instanceof Error ? err.message : "Failed to generate certificates";
      return NextResponse.json({ error: message }, { status: 400 });
    }
  });
}
