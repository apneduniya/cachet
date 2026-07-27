import { eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "../../../../../db";
import { event } from "../../../../../db/schema";
import { withOrganizerSession } from "../../../../../lib/auth/requireOrganizer";

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  return withOrganizerSession(async (session) => {
    const { id: eventId } = await params;
    const db = getDb();
    const [evt] = await db.select().from(event).where(eq(event.id, eventId)).limit(1);
    if (!evt) return NextResponse.json({ error: "Event not found" }, { status: 404 });
    if (!evt.lastDryRunAt) {
      return NextResponse.json({ error: "Run a dry run before approving — there's nothing to approve yet." }, { status: 409 });
    }

    const [updated] = await db
      .update(event)
      .set({ dryRunApprovedAt: sql`now()`, dryRunApprovedByUserId: session.userId })
      .where(eq(event.id, eventId))
      .returning();

    return NextResponse.json({ event: updated });
  });
}
