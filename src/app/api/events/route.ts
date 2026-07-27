import { eq } from "drizzle-orm";
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "../../../db";
import { event } from "../../../db/schema";
import { withOrganizerSession } from "../../../lib/auth/requireOrganizer";
import { getOrCreateDefaultOrganization } from "../../../lib/org";

function slugify(name: string): string {
  return (
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/(^-|-$)/g, "") || "event"
  );
}

export async function GET() {
  return withOrganizerSession(async () => {
    const db = getDb();
    const org = await getOrCreateDefaultOrganization(db);
    const rows = await db.select().from(event).where(eq(event.organizationId, org.id)).orderBy(event.createdAt);
    return NextResponse.json({ events: rows });
  });
}

export async function POST(request: NextRequest) {
  return withOrganizerSession(async (session) => {
    const body = (await request.json().catch(() => null)) as { name?: unknown } | null;
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    if (!name) return NextResponse.json({ error: "name is required" }, { status: 400 });

    const db = getDb();
    const org = await getOrCreateDefaultOrganization(db);

    const baseSlug = slugify(name);
    let slug = baseSlug;
    for (let attempt = 1; ; attempt++) {
      const [conflict] = await db.select({ id: event.id }).from(event).where(eq(event.slug, slug)).limit(1);
      if (!conflict) break;
      slug = `${baseSlug}-${attempt + 1}`;
    }

    const [created] = await db
      .insert(event)
      .values({ organizationId: org.id, createdByUserId: session.userId, name, slug })
      .returning();

    return NextResponse.json({ event: created }, { status: 201 });
  });
}
