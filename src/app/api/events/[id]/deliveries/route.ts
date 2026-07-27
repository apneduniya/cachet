import { eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "../../../../../db";
import { certificate, delivery, generationSkip, participant } from "../../../../../db/schema";
import { withOrgMembership } from "../../../../../lib/auth/requireMembership";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id: eventId } = await params;
  return withOrgMembership(eventId, "member", async () => {
    const db = getDb();

    const rows = await db
      .select({ status: delivery.status, count: sql<number>`count(*)::int` })
      .from(delivery)
      .innerJoin(certificate, sql`${certificate.id} = ${delivery.certificateId}`)
      .where(sql`${certificate.eventId} = ${eventId}`)
      .groupBy(delivery.status);

    const counts: Record<string, number> = { QUEUED: 0, SENDING: 0, SENT: 0, FAILED: 0, BOUNCED: 0, REVIEW: 0 };
    for (const row of rows) counts[row.status] = row.count;

    // Persisted (not just returned-once-then-forgotten) so "N participants were
    // never generated, here's why" survives a page reload -- see generate.ts's
    // generationSkip table.
    const skipped = await db
      .select({ participantId: generationSkip.participantId, name: participant.name, reason: generationSkip.reason })
      .from(generationSkip)
      .innerJoin(participant, eq(participant.id, generationSkip.participantId))
      .where(eq(participant.eventId, eventId));

    return NextResponse.json({ counts, skipped });
  });
}
