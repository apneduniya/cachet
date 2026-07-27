import { eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "../../../../../db";
import { event } from "../../../../../db/schema";
import { withOrgMembership } from "../../../../../lib/auth/requireMembership";

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id: eventId } = await params;
  return withOrgMembership(eventId, "organizer", async (session) => {
    const db = getDb();
    // withOrgMembership already confirmed this event exists and belongs to
    // the caller's org -- this lookup is for lastDryRunAt, not an existence check.
    const [evt] = await db.select().from(event).where(eq(event.id, eventId)).limit(1);
    if (!evt || !evt.lastDryRunAt) {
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
