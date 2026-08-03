import { NextResponse, type NextRequest } from "next/server";
import { APIError } from "better-auth/api";
import { auth } from "../../../lib/auth/betterAuth";
import { withSession } from "../../../lib/auth/requireMembership";
import { slugify } from "../../../lib/slugify";

// "invites" is a literal sibling path to [orgSlug] (src/app/orgs/invites/...,
// the global invite-accept flow) -- Next.js always resolves a literal
// segment over a dynamic one, so an org slugged "invites" would silently
// shadow its own /orgs/invites/events, never reachable as itself.
const RESERVED_ORG_SLUGS = new Set(["invites"]);

/**
 * Thin wrapper around auth.api.createOrganization -- the cap
 * (organizationLimit) and last-organizer guard live in betterAuth.ts's
 * config/hooks, but the slug MUST be computed here rather than in a
 * beforeCreateOrganization hook: Better Auth's own /organization/create
 * requires `slug` in the request body and checks it for collisions BEFORE
 * that hook ever runs (confirmed via source), so a hook-computed slug would
 * be too late to affect the collision check. This also remaps Better Auth's
 * native error codes/statuses (403/400) to this app's existing contract
 * (429/409), which its client-side callers (CreateOrgDialog.tsx) already
 * expect.
 */
export async function POST(request: NextRequest) {
  return withSession(async (session) => {
    const body = (await request.json().catch(() => null)) as { name?: unknown } | null;
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    if (!name) return NextResponse.json({ error: "Organization name is required" }, { status: 400 });

    // Rejects a taken slug outright rather than auto-suffixing (unlike event
    // slugs) -- a self-service org creator wants control over their own
    // vanity handle, not a silently appended "-2".
    const slug = slugify(name, "org");
    if (RESERVED_ORG_SLUGS.has(slug)) {
      return NextResponse.json({ error: "That name is already taken (or too similar to one that is) — try another." }, { status: 409 });
    }

    try {
      const created = await auth.api.createOrganization({
        body: { name, slug, userId: session.userId },
        headers: request.headers,
      });
      return NextResponse.json({ organization: created }, { status: 201 });
    } catch (err) {
      if (err instanceof APIError) {
        if (err.status === "FORBIDDEN") {
          return NextResponse.json(
            { error: "You've created 5 organizations in the last 24 hours — try again tomorrow." },
            { status: 429 }
          );
        }
        if (err.status === "BAD_REQUEST") {
          return NextResponse.json(
            { error: "That name is already taken (or too similar to one that is) — try another." },
            { status: 409 }
          );
        }
      }
      throw err;
    }
  });
}
