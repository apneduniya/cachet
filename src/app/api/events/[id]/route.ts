import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "../../../../db";
import { event } from "../../../../db/schema";
import { withOrganizerSession } from "../../../../lib/auth/requireOrganizer";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  return withOrganizerSession(async () => {
    const { id } = await params;
    const db = getDb();
    const [row] = await db.select().from(event).where(eq(event.id, id)).limit(1);
    if (!row) return NextResponse.json({ error: "Event not found" }, { status: 404 });
    return NextResponse.json({ event: row });
  });
}
