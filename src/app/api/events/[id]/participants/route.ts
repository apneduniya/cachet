import { eq, sql } from "drizzle-orm";
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "../../../../../db";
import { event, participant } from "../../../../../db/schema";
import { withOrganizerSession } from "../../../../../lib/auth/requireOrganizer";
import { invalidateDryRunApproval } from "../../../../../lib/certificates/dryRun";
import { validateCsv } from "../../../../../lib/csv/validate";
import { upsertParticipants } from "../../../../../lib/participants/upsert";

const MAX_CSV_BYTES = 5 * 1024 * 1024; // 5 MB -- comfortably above any realistic participant list

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  return withOrganizerSession(async () => {
    const { id: eventId } = await params;
    const db = getDb();
    const rows = await db.select().from(participant).where(eq(participant.eventId, eventId)).orderBy(participant.name);
    return NextResponse.json({ participants: rows });
  });
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withOrganizerSession(async () => {
    const { id: eventId } = await params;
    const db = getDb();
    const [evt] = await db.select({ id: event.id }).from(event).where(eq(event.id, eventId)).limit(1);
    if (!evt) return NextResponse.json({ error: "Event not found" }, { status: 404 });

    const formData = await request.formData();
    const file = formData.get("csv");
    if (!(file instanceof File)) return NextResponse.json({ error: "Missing csv file" }, { status: 400 });
    if (file.size > MAX_CSV_BYTES) {
      return NextResponse.json({ error: `CSV is too large (max ${MAX_CSV_BYTES / 1024 / 1024} MB).` }, { status: 413 });
    }

    const text = await file.text();
    const result = validateCsv(text);

    if (!result.ok) {
      return NextResponse.json({ ok: false, fatalError: result.fatalError, detectedHeaders: result.detectedHeaders }, { status: 400 });
    }

    const summary = await upsertParticipants(db, eventId, result.participants);
    const [{ count }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(participant)
      .where(eq(participant.eventId, eventId));

    // Any CSV change invalidates a prior dry-run review -- the previewed
    // sample or a previewed participant's own data may no longer match.
    await invalidateDryRunApproval(db, eventId);

    return NextResponse.json({
      ok: true,
      totalRows: result.totalRows,
      issues: result.issues,
      excludedCount: result.excluded.length,
      ...summary,
      totalParticipants: count,
    });
  });
}
