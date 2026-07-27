import { and, eq, gte, isNull, sql } from "drizzle-orm";
import { NextResponse, type NextRequest } from "next/server";
import { DatabaseError } from "pg-protocol";
import { getDb } from "../../../db";
import { membership, organization } from "../../../db/schema";
import { withSession } from "../../../lib/auth/requireMembership";
import { slugify } from "../../../lib/slugify";

// Cheap insurance, not a feature: org creation is fully self-service with no
// admin gate (confirmed decision), and there's no rate-limiting anywhere
// else in this codebase -- without this, one account could spin up unbounded
// orgs against the shared Neon/R2/Brevo quota.
const MAX_ORGS_CREATED_PER_DAY = 5;

// "invites" is a literal sibling path to [orgSlug] (src/app/orgs/invites/...,
// the global invite-accept flow) -- Next.js always resolves a literal
// segment over a dynamic one, so an org slugged "invites" would silently
// shadow its own /orgs/invites/events, never reachable as itself.
const RESERVED_ORG_SLUGS = new Set(["invites"]);

export async function POST(request: NextRequest) {
  return withSession(async (session) => {
    const body = (await request.json().catch(() => null)) as { name?: unknown } | null;
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    if (!name) return NextResponse.json({ error: "Organization name is required" }, { status: 400 });

    const db = getDb();

    // invitedByUserId IS NULL identifies "joined by creating it" rows (see
    // membership's own comment) -- distinct from being invited into someone
    // else's org, which shouldn't count against this cap.
    const [{ count: recentlyCreated }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(membership)
      .where(
        and(
          eq(membership.userId, session.userId),
          isNull(membership.invitedByUserId),
          gte(membership.createdAt, sql`now() - interval '24 hours'`)
        )
      );
    if (recentlyCreated >= MAX_ORGS_CREATED_PER_DAY) {
      return NextResponse.json(
        { error: `You've created ${MAX_ORGS_CREATED_PER_DAY} organizations in the last 24 hours — try again tomorrow.` },
        { status: 429 }
      );
    }

    // Rejects a taken slug outright rather than auto-suffixing (unlike event
    // slugs) -- a self-service org creator wants control over their own
    // vanity handle, not a silently appended "-2".
    const slug = slugify(name, "org");
    if (RESERVED_ORG_SLUGS.has(slug)) {
      return NextResponse.json(
        { error: "That name is already taken (or too similar to one that is) — try another." },
        { status: 409 }
      );
    }
    const [conflict] = await db.select({ id: organization.id }).from(organization).where(eq(organization.slug, slug)).limit(1);
    if (conflict) {
      return NextResponse.json(
        { error: "That name is already taken (or too similar to one that is) — try another." },
        { status: 409 }
      );
    }

    let created: typeof organization.$inferSelect;
    try {
      created = await db.transaction(async (tx) => {
        const [org] = await tx.insert(organization).values({ name, slug }).returning();
        await tx.insert(membership).values({ organizationId: org.id, userId: session.userId, role: "organizer" });
        return org;
      });
    } catch (err) {
      // The slug-availability check above only shrinks the race window, it
      // doesn't close it -- a concurrent create of the same slug can still
      // collide here as a unique-violation (23505) on organization.slug.
      // Only that specific error is a "name taken" case; anything else
      // (connection drop, deadlock, FK violation) is a genuine failure and
      // must not be reported to the user as "try another name" -- rethrow so
      // it surfaces as a 500 like any other unexpected error.
      if (err instanceof DatabaseError && err.code === "23505") {
        return NextResponse.json(
          { error: "That name is already taken (or too similar to one that is) — try another." },
          { status: 409 }
        );
      }
      throw err;
    }

    return NextResponse.json({ organization: created }, { status: 201 });
  });
}
