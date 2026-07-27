import { and, eq } from "drizzle-orm";
import { NextResponse, type NextRequest } from "next/server";
import { DatabaseError } from "pg-protocol";
import { getDb } from "../../../db";
import { event, organization } from "../../../db/schema";
import { assertOrgMembership, withSession } from "../../../lib/auth/requireMembership";
import { slugify } from "../../../lib/slugify";

// A same-name double-submit (or two organizers) in the same org can still
// race past the "slug free" check below before either insert commits --
// this bounds how many times we retry the next suffix against the real
// unique-violation before giving up, rather than 500ing on the first collision.
const MAX_SLUG_INSERT_ATTEMPTS = 5;

// GET (list) had no callers anywhere in the client code -- the /orgs/[orgSlug]/events
// page queries the DB directly as a server component, same as it always did.
// Deleted rather than reworked for an org-slug world with zero consumers.

export async function POST(request: NextRequest) {
  return withSession(async (session) => {
    const body = (await request.json().catch(() => null)) as { name?: unknown; orgSlug?: unknown } | null;
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    const orgSlug = typeof body?.orgSlug === "string" ? body.orgSlug : "";
    if (!name) return NextResponse.json({ error: "name is required" }, { status: 400 });
    if (!orgSlug) return NextResponse.json({ error: "orgSlug is required" }, { status: 400 });

    const db = getDb();
    const [org] = await db.select().from(organization).where(eq(organization.slug, orgSlug)).limit(1);
    if (!org) return NextResponse.json({ error: "Organization not found" }, { status: 404 });

    await assertOrgMembership(session, org.id, "organizer");

    // Scoped to this org now, not globally unique (see event.slug's own
    // comment in schema.ts) -- two different orgs can each use the same slug.
    // The availability check only shrinks the race window, it doesn't close
    // it -- a concurrent create of the same name in this org can still
    // collide on event_org_slug_unique_idx between the check and the insert.
    // On that specific unique-violation, re-run the check from the next
    // suffix (same attempt counter, so it never re-tries a suffix already
    // known taken) instead of 500ing on the first collision.
    const baseSlug = slugify(name, "event");
    let slug = baseSlug;
    let created: typeof event.$inferSelect | undefined;
    for (let attempt = 1; !created; attempt++) {
      const [conflict] = await db
        .select({ id: event.id })
        .from(event)
        .where(and(eq(event.organizationId, org.id), eq(event.slug, slug)))
        .limit(1);
      if (conflict) {
        if (attempt >= MAX_SLUG_INSERT_ATTEMPTS) throw new Error(`Could not find a free slug for event "${name}" after ${attempt} attempts`);
        slug = `${baseSlug}-${attempt + 1}`;
        continue;
      }
      try {
        [created] = await db
          .insert(event)
          .values({ organizationId: org.id, createdByUserId: session.userId, name, slug })
          .returning();
      } catch (err) {
        if (!(err instanceof DatabaseError && err.code === "23505") || attempt >= MAX_SLUG_INSERT_ATTEMPTS) throw err;
        slug = `${baseSlug}-${attempt + 1}`;
      }
    }

    return NextResponse.json({ event: created }, { status: 201 });
  });
}
