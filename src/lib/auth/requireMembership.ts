import { and, eq } from "drizzle-orm";
import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { getDb } from "../../db";
import { event, member, organization } from "../../db/schema";
import { auth } from "./betterAuth";

/**
 * Deliberately just identity, no role and no org/membership info -- every
 * org-scoped action still does a live per-request lookup against the
 * `membership` table (see hasOrgMembership below) so a demotion/removal
 * takes effect on the very next request, not whenever a session happens to
 * expire. session.ts (the old stateless-JWT SessionPayload) is gone; this is
 * its replacement, now backed by Better Auth's own DB-checked session.
 */
export interface SessionPayload {
  userId: string;
  email: string;
}

export class UnauthorizedError extends Error {}
export class ForbiddenError extends Error {}

export type MembershipRole = "member" | "organizer";
const ROLE_RANK: Record<MembershipRole, number> = { member: 0, organizer: 1 };

/** Just "is there a valid session" -- no role/org check. There's no global role to check anymore; see SessionPayload's own comment. */
export async function requireSession(): Promise<SessionPayload> {
  const result = await auth.api.getSession({ headers: await headers() });
  if (!result?.session || !result.user) throw new UnauthorizedError("Session required.");
  return { userId: result.user.id, email: result.user.email };
}

/**
 * Live per-request lookup against Better Auth's `member` table -- never
 * cached in the session (see SessionPayload's own comment), so
 * removing/demoting someone takes effect on their very next request, not
 * whenever their 30-day session happens to expire. Exported (not just used
 * internally) so this -- the actual DB-level authorization decision -- is
 * directly testable without needing Next's request context (unlike
 * requireSession, which calls next/headers' headers()).
 *
 * Always runs on its own connection via getDb() -- if ever called from
 * inside a db.transaction() callback, it will NOT see that transaction's
 * uncommitted writes. No current caller does this.
 */
export async function hasOrgMembership(userId: string, organizationId: string, requiredRole: MembershipRole): Promise<boolean> {
  const db = getDb();
  const [row] = await db
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
    .limit(1);
  // member.role is a free-form TEXT column in Better Auth's own schema (not a
  // DB enum) -- the CHECK constraint in schema.ts guarantees it's one of
  // MembershipRole's two values, so this cast is safe.
  return !!row && ROLE_RANK[row.role as MembershipRole] >= ROLE_RANK[requiredRole];
}

/**
 * The event->org resolution plus membership check, without the cookie
 * resolution -- same split as hasOrgMembership, for the same testability
 * reason. withOrgMembership is a thin wrapper adding session resolution.
 */
export async function hasEventMembership(userId: string, eventId: string, requiredRole: MembershipRole): Promise<boolean> {
  const db = getDb();
  const [evt] = await db.select({ organizationId: event.organizationId }).from(event).where(eq(event.id, eventId)).limit(1);
  return !!evt && (await hasOrgMembership(userId, evt.organizationId, requiredRole));
}

/**
 * The "look up an org by its URL slug" query, centralized -- was duplicated
 * verbatim across every /orgs/[orgSlug]/* page and /api/orgs/[orgSlug]/*
 * route. Returns null for "no such org"; callers decide the right response
 * (404 for pages/API, or folding into the same not-a-member 404 where that
 * matters). Same non-transactional caveat as hasOrgMembership above.
 */
export async function resolveOrgBySlug(orgSlug: string): Promise<typeof organization.$inferSelect | null> {
  const db = getDb();
  const [org] = await db.select().from(organization).where(eq(organization.slug, orgSlug)).limit(1);
  return org ?? null;
}

export interface UserOrgSummary {
  id: string;
  name: string;
  slug: string;
  role: MembershipRole;
}

/**
 * Every org the caller belongs to, role-narrowed to MembershipRole -- shared
 * by the /orgs picker and the /orgs/[orgSlug] sidebar so the query and the
 * role-narrowing can't drift between the two. Membership is the join
 * condition itself, so "does this list contain slug X" already answers both
 * "does org X exist" and "am I a member of it" in one query.
 */
export async function listUserOrgs(userId: string): Promise<UserOrgSummary[]> {
  const db = getDb();
  const orgs = await db
    .select({ id: organization.id, name: organization.name, slug: organization.slug, role: member.role })
    .from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(eq(member.userId, userId))
    .orderBy(organization.name);
  return orgs.map((o) => ({ ...o, role: o.role === "organizer" ? "organizer" : "member" }));
}

/** For handlers that resolve their own organizationId (e.g. list/create) rather than an existing eventId. Throws ForbiddenError, caught by withSession. */
export async function assertOrgMembership(session: SessionPayload, organizationId: string, requiredRole: MembershipRole): Promise<void> {
  if (!(await hasOrgMembership(session.userId, organizationId, requiredRole))) {
    throw new ForbiddenError("You don't have access to this organization.");
  }
}

/**
 * Wraps a route handler with "any valid session, plus map a thrown
 * ForbiddenError to 403" -- for routes that resolve their own org and call
 * assertOrgMembership themselves inside the handler body.
 */
export async function withSession(handler: (session: SessionPayload) => Promise<NextResponse>): Promise<NextResponse> {
  let session: SessionPayload;
  try {
    session = await requireSession();
  } catch (err) {
    if (err instanceof UnauthorizedError) return NextResponse.json({ error: err.message }, { status: 401 });
    throw err;
  }
  try {
    return await handler(session);
  } catch (err) {
    if (err instanceof ForbiddenError) return NextResponse.json({ error: err.message }, { status: 403 });
    throw err;
  }
}

/**
 * Wraps a route handler keyed by an existing event: resolves the event's
 * organizationId, then requires the caller to have at least `requiredRole`
 * membership in it. This is the actual fix for the cross-tenant gap that
 * existed before this table did -- previously any session with the old
 * global role "organizer" could touch any event by ID, regardless of which
 * org it belonged to (harmless only because exactly one org existed per
 * deployment).
 *
 * Deliberately returns the SAME 404 for "no such event" and "event exists
 * but you're not a member of its org" -- an ID can't be used to probe
 * whether an event exists in an organization you don't belong to.
 */
export async function withOrgMembership(
  eventId: string,
  requiredRole: MembershipRole,
  handler: (session: SessionPayload) => Promise<NextResponse>
): Promise<NextResponse> {
  let session: SessionPayload;
  try {
    session = await requireSession();
  } catch (err) {
    if (err instanceof UnauthorizedError) return NextResponse.json({ error: err.message }, { status: 401 });
    throw err;
  }

  if (!(await hasEventMembership(session.userId, eventId, requiredRole))) {
    return NextResponse.json({ error: "Event not found" }, { status: 404 });
  }

  return handler(session);
}
