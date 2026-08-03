import { APIError, createAuthMiddleware } from "better-auth/api";
import { and, eq, gte, isNull, sql } from "drizzle-orm";
import { getDb } from "../../db";
import { invitation, member, organization, user } from "../../db/schema";
import { OrgInviteEmail } from "../../emails/OrgInviteEmail";
import { generateMagicToken, hashToken } from "./magicToken";
import { requireEnv } from "../env";
import { getMailProviderFromEnv } from "../mail";
import { renderEmail } from "../mail/render";
import { isValidEmailShape } from "../csv/validate";
import { mintSessionCookieForUserId } from "./mintSession";

export type MembershipRole = "member" | "organizer";

const MAX_ORGS_CREATED_PER_DAY = 5;
const MAX_INVITES_PER_ORG_PER_DAY = 20;
const RESEND_COOLDOWN_MS = 60 * 1000;

// ---------------------------------------------------------------------------
// 3.2 Rolling-24h caps
// ---------------------------------------------------------------------------

/**
 * For organizationLimit's function form. Confirmed against the installed
 * better-auth@1.6.25 types (not assumed from docs): this must return true
 * when the limit IS reached (inverted from what "Limit" sounds like) --
 * `organizationLimit?: (user) => Awaitable<boolean>` where "The function
 * should return true if the user has reached their organization limit".
 * Counts only founding-member rows (invitedByUserId IS NULL) created in the
 * last 24h, same metric the old hand-rolled api/orgs/route.ts used.
 */
export async function hasReachedOrganizationCreationLimit(userId: string): Promise<boolean> {
  const db = getDb();
  const [{ count }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(member)
    .where(and(eq(member.userId, userId), isNull(member.invitedByUserId), gte(member.createdAt, sql`now() - interval '24 hours'`)));
  return count >= MAX_ORGS_CREATED_PER_DAY;
}

// ---------------------------------------------------------------------------
// 3.1 Bearer-token invite resend cooldown + rolling-24h invite cap
// ---------------------------------------------------------------------------

/**
 * Better Auth's own organizationHooks.beforeCreateInvitation never fires on
 * the resend branch (confirmed via source: that branch returns early, before
 * the hook-invocation lines run), and its own `resend`/
 * cancelPendingInvitationsOnReInvite mechanics have no time-based throttle at
 * all. This top-level hooks.before is the only mechanism that sees every
 * single call to /organization/invite-member, fresh or not, before any of
 * that internal branching runs -- so it's where both the cooldown and the
 * rolling-24h cap (a metric invitationLimit's function form cannot express;
 * confirmed via source it returns a max *count*, not a boolean, a
 * structurally different thing) have to live.
 */
export const orgEndpointInterceptHook = createAuthMiddleware(async (ctx) => {
  if (ctx.path !== "/organization/invite-member") return;

  const organizationId = ctx.body?.organizationId as string | undefined;
  const rawEmail = ctx.body?.email as string | undefined;
  if (!organizationId || !rawEmail) return; // let Better Auth's own validation reject a malformed body
  const email = rawEmail.trim().toLowerCase();

  const db = getDb();

  const [{ count: recentInvites }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(invitation)
    .where(and(eq(invitation.organizationId, organizationId), gte(invitation.createdAt, sql`now() - interval '24 hours'`)));
  if (recentInvites >= MAX_INVITES_PER_ORG_PER_DAY) {
    throw new APIError("TOO_MANY_REQUESTS", {
      message: `This organization has sent ${MAX_INVITES_PER_ORG_PER_DAY} invites in the last 24 hours — try again tomorrow.`,
    });
  }

  const [existingPending] = await db
    .select({ id: invitation.id, createdAt: invitation.createdAt })
    .from(invitation)
    .where(and(eq(invitation.organizationId, organizationId), sql`lower(${invitation.email}) = ${email}`, eq(invitation.status, "pending")))
    .limit(1);

  if (existingPending) {
    const msSinceLastSent = Date.now() - existingPending.createdAt.getTime();
    if (msSinceLastSent < RESEND_COOLDOWN_MS) {
      // Silent no-op, not an error -- indistinguishable from the losing half
      // of a legitimate concurrent double-invite, same reasoning the old
      // hand-rolled createOrgInvite used. sent:false lets the UI show an
      // accurate message instead of a false "Invite sent."
      return ctx.json({ id: existingPending.id, sent: false });
    }
  }
});

// ---------------------------------------------------------------------------
// 3.3 Last-organizer race safety: promote/demote/remove bypass Better Auth's
// own updateMemberRole/removeMember endpoints entirely
// ---------------------------------------------------------------------------

/**
 * Neither Better Auth's native last-owner guard NOR a hook-based one
 * (organizationHooks, or even a top-level hooks.before) can make this
 * atomic, because the actual role UPDATE/member DELETE happens inside
 * Better Auth's own adapter call, in a SEPARATE transaction from any
 * pre-check a hook runs -- a hook's `SELECT ... FOR UPDATE` commits (and
 * releases its lock) before Better Auth's own write ever executes, so two
 * concurrent requests can each pass the pre-check before either's write
 * lands, leaving zero organizers. Confirmed by live-testing this exact
 * race: an earlier version of this guard, implemented as a hooks.before
 * pre-check calling into auth.api.updateMemberRole afterward, let two
 * concurrent demotes of two different organizers both succeed. The only
 * way to make the check-then-write atomic is to do the write ourselves, in
 * the SAME transaction as the lock -- so these two functions bypass
 * auth.api.updateMemberRole/removeMember completely and talk to the
 * `member` table directly, the same shape as the original hand-rolled
 * membershipService.ts.
 */
export class LastOrganizerError extends Error {}
export class MembershipNotFoundError extends Error {}

const LAST_ORGANIZER_MESSAGE = "This is the only organizer left in this organization — promote someone else first.";

export async function updateMemberRole(organizationId: string, targetUserId: string, newRole: MembershipRole): Promise<void> {
  const db = getDb();
  await db.transaction(async (tx) => {
    if (newRole === "member") {
      const organizers = await tx
        .select({ userId: member.userId })
        .from(member)
        .where(and(eq(member.organizationId, organizationId), eq(member.role, "organizer")))
        .for("update");
      const targetIsCurrentlyOrganizer = organizers.some((o) => o.userId === targetUserId);
      if (targetIsCurrentlyOrganizer && organizers.length <= 1) throw new LastOrganizerError(LAST_ORGANIZER_MESSAGE);
    }

    const [updated] = await tx
      .update(member)
      .set({ role: newRole })
      .where(and(eq(member.organizationId, organizationId), eq(member.userId, targetUserId)))
      .returning({ id: member.id });
    if (!updated) throw new MembershipNotFoundError("This user is not a member of this organization.");
  });
}

export async function removeMember(organizationId: string, targetUserId: string): Promise<void> {
  const db = getDb();
  await db.transaction(async (tx) => {
    const organizers = await tx
      .select({ userId: member.userId })
      .from(member)
      .where(and(eq(member.organizationId, organizationId), eq(member.role, "organizer")))
      .for("update");
    const targetIsCurrentlyOrganizer = organizers.some((o) => o.userId === targetUserId);
    if (targetIsCurrentlyOrganizer && organizers.length <= 1) throw new LastOrganizerError(LAST_ORGANIZER_MESSAGE);

    const [deleted] = await tx
      .delete(member)
      .where(and(eq(member.organizationId, organizationId), eq(member.userId, targetUserId)))
      .returning({ id: member.id });
    if (!deleted) throw new MembershipNotFoundError("This user is not a member of this organization.");
  });
}

// Note: org creation's slug is computed in the thin wrapper route
// (api/orgs/route.ts) that calls auth.api.createOrganization, not via an
// organizationHooks.beforeCreateOrganization hook -- Better Auth's own
// /organization/create requires `slug` in the request body and checks it for
// collisions BEFORE that hook ever runs (confirmed via source: crud-org.mjs
// checks `ctx.body.slug` for a collision, then only afterward calls
// beforeCreateOrganization), so computing the slug in a hook would be too
// late to affect that check.

// ---------------------------------------------------------------------------
// 3.1 / 3.4 / 3.5 Bearer-token invite create/accept (Better Auth's own
// acceptInvitation is session-gated + capability-by-id, incompatible with a
// brand-new invitee who has no session yet -- see schema.ts's invitation
// table comment)
// ---------------------------------------------------------------------------

export class AlreadyMemberError extends Error {}

export async function createOrgInvite(
  organizationId: string,
  organizationName: string,
  rawEmail: string,
  role: MembershipRole,
  headers: Headers
): Promise<{ sent: boolean }> {
  const email = rawEmail.trim();
  if (!email || !isValidEmailShape(email)) throw new APIError("BAD_REQUEST", { message: "A valid email is required" });
  if (role !== "member" && role !== "organizer") throw new APIError("BAD_REQUEST", { message: 'role must be "member" or "organizer"' });

  const db = getDb();
  const normalizedEmail = email.toLowerCase();

  // Inviting someone already in the org (by email, not userId -- they may
  // not even have a user row yet) is a no-op error, not a new invite.
  const [existingUser] = await db.select({ id: user.id }).from(user).where(sql`lower(${user.email}) = ${normalizedEmail}`).limit(1);
  if (existingUser) {
    const [existingMembership] = await db
      .select({ id: member.id })
      .from(member)
      .where(and(eq(member.organizationId, organizationId), eq(member.userId, existingUser.id)))
      .limit(1);
    if (existingMembership) throw new AlreadyMemberError(`${email} is already a member of this organization.`);
  }

  const { raw, hash } = generateMagicToken();

  // The daily cap + resend-cooldown are enforced inside inviteInterceptHook
  // (a hooks.before wired globally in betterAuth.ts), which runs for this
  // in-process call exactly as it would for a real HTTP request.
  const { auth } = await import("./betterAuth");
  const created = (await auth.api.createInvitation({
    body: { email: normalizedEmail, role, organizationId, tokenHash: hash },
    headers,
  })) as unknown as { sent?: boolean };

  if (created && created.sent === false) {
    return { sent: false }; // cooldown no-op -- see inviteInterceptHook
  }

  const acceptUrl = `${requireEnv("APP_BASE_URL")}/orgs/invites/${raw}`;
  const { html, text } = await renderEmail(OrgInviteEmail({ organizationName, role, acceptUrl }));
  await getMailProviderFromEnv().send({
    to: { email: normalizedEmail },
    subject: `You're invited to join ${organizationName} on Cachet`,
    html,
    text,
  });
  return { sent: true };
}

export interface InvitePreview {
  organizationName: string;
  role: MembershipRole;
  invitedEmail: string;
  /** false if expired/revoked/already accepted/not found -- doesn't distinguish which, same as acceptOrgInvite. */
  valid: boolean;
}

/** Read-only lookup for the invite landing page -- does NOT mark the invite accepted; only acceptOrgInvite does that. */
export async function previewOrgInvite(rawToken: string): Promise<InvitePreview | null> {
  const db = getDb();
  const hash = hashToken(rawToken);
  const [invite] = await db.select().from(invitation).where(eq(invitation.tokenHash, hash)).limit(1);
  if (!invite) return null;

  const [org] = await db.select({ name: organization.name }).from(organization).where(eq(organization.id, invite.organizationId)).limit(1);
  if (!org) return null;

  const valid = invite.status === "pending" && invite.expiresAt.getTime() >= Date.now();
  return { organizationName: org.name, role: invite.role as MembershipRole, invitedEmail: invite.email, valid };
}

export type AcceptInviteResult =
  | { status: "accepted"; sessionCookie: string; organizationSlug: string }
  | { status: "invalid_or_expired" }
  | { status: "email_mismatch"; invitedEmail: string };

/**
 * Deliberately NOT mirroring the claim flow's "always overwrite whatever
 * session is active" behavior -- claim only ever grants access to your own
 * already-issued certificates (low stakes), but an invite can grant
 * `organizer` (real write access to someone else's org). If a different
 * identity is already signed in, this returns email_mismatch instead of
 * silently switching the browser's session out from under them.
 */
export async function acceptOrgInvite(rawToken: string, currentSessionEmail: string | null): Promise<AcceptInviteResult> {
  const db = getDb();
  const hash = hashToken(rawToken);
  const [invite] = await db.select().from(invitation).where(eq(invitation.tokenHash, hash)).limit(1);
  if (!invite || invite.status !== "pending" || invite.expiresAt.getTime() < Date.now()) {
    return { status: "invalid_or_expired" };
  }

  if (currentSessionEmail && currentSessionEmail.toLowerCase() !== invite.email.toLowerCase()) {
    return { status: "email_mismatch", invitedEmail: invite.email };
  }

  const [org] = await db.select().from(organization).where(eq(organization.id, invite.organizationId)).limit(1);
  if (!org) return { status: "invalid_or_expired" }; // org gone between invite and accept -- treat as expired, not a crash

  // Race-safe get-or-create, same pattern used throughout this codebase
  // (claims/service.ts) for "identity established via our own token, not
  // Better Auth's sign-up flow".
  const [existing] = await db.select().from(user).where(sql`lower(${user.email}) = ${invite.email}`).limit(1);
  let targetUserId = existing?.id;
  if (!targetUserId) {
    const [inserted] = await db.insert(user).values({ email: invite.email }).onConflictDoNothing().returning();
    if (inserted) {
      targetUserId = inserted.id;
    } else {
      const [nowExisting] = await db.select().from(user).where(sql`lower(${user.email}) = ${invite.email}`).limit(1);
      if (!nowExisting) throw new Error(`Failed to create or find user for email: ${invite.email}`);
      targetUserId = nowExisting.id;
    }
  }

  // Server-only direct insert, bypassing the plugin's own session-gated
  // acceptInvitation entirely -- onConflictDoNothing race safety comes from
  // member_org_user_unique; a concurrent double-accept of the same token
  // lands here twice with the same (org, user) pair.
  await db
    .insert(member)
    .values({ organizationId: invite.organizationId, userId: targetUserId, role: invite.role, invitedByUserId: invite.inviterId })
    .onConflictDoNothing();
  await db.update(invitation).set({ status: "accepted" }).where(eq(invitation.id, invite.id));

  const sessionCookie = await mintSessionCookieForUserId(targetUserId);
  return { status: "accepted", sessionCookie, organizationSlug: org.slug };
}

export async function revokeOrgInvite(organizationId: string, inviteId: string): Promise<boolean> {
  const db = getDb();
  const [revoked] = await db
    .update(invitation)
    .set({ status: "revoked" })
    .where(and(eq(invitation.id, inviteId), eq(invitation.organizationId, organizationId), eq(invitation.status, "pending")))
    .returning({ id: invitation.id });
  return !!revoked;
}
