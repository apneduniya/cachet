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

/**
 * `invitation.status` is free-text with no CHECK constraint (unlike
 * `role`), so classification must not blindly cast an unrecognized value.
 * Shared by previewOrgInvite (display) and accept/decline (action) so "what
 * counts as expired" and "what an unrecognized value maps to" can't drift
 * between the two layers.
 */
export type InviteStatus = "pending" | "expired" | "accepted" | "declined" | "revoked" | "canceled" | "unavailable";

export function classifyInviteStatus(row: { status: string; expiresAt: Date }): InviteStatus {
  if (row.status === "pending") {
    return row.expiresAt.getTime() < Date.now() ? "expired" : "pending";
  }
  switch (row.status) {
    case "accepted":
    case "declined":
    case "revoked":
    case "canceled":
      return row.status;
    default:
      // Confirmed real, not hypothetical: cancelPendingInvitationsOnReInvite
      // (betterAuth.ts) sets exactly this status when an organizer resends
      // past the cooldown, superseding the old row. Anything else landing
      // here is genuinely unexpected given the column has no CHECK
      // constraint -- deliberately does NOT guess a specific reason (e.g.
      // falling back to "revoked" would be actively dishonest messaging).
      console.warn(`[orgInvite] unrecognized invitation.status "${row.status}" (id=${(row as { id?: string }).id})`);
      return "unavailable";
  }
}

/**
 * Shared, human-readable copy for every non-actionable invite state, used by
 * both the invite landing page (display, keyed by InviteStatus -- the row's
 * own state) and the accept/decline routes (JSON error bodies, keyed by
 * InviteTerminalStatus via terminalStatusMessage below -- the action
 * layer's outcome vocabulary, which distinguishes accept's own
 * "already_accepted" outcome from its "accepted" success case since those
 * two carry different payload shapes). Sharing one table keeps the two
 * layers' wording from drifting apart.
 */
export const INVITE_STATUS_MESSAGES: Record<Exclude<InviteStatus, "pending"> | "not_found", string> = {
  not_found: "This invite link doesn't exist.",
  expired: "This invite has expired. Ask the organizer to send a new one.",
  accepted: "This invite has already been accepted.",
  declined: "You already declined this invite.",
  revoked: "This invite was revoked by the organization.",
  canceled: "This invite was replaced by a newer one — check your email for the most recent invite link.",
  unavailable: "This invite link is no longer available.",
};

export interface InvitePreview {
  organizationName: string;
  role: MembershipRole;
  invitedEmail: string;
  status: InviteStatus;
}

/** Read-only lookup for the invite landing page -- does NOT mark the invite accepted; only acceptOrgInvite/declineOrgInvite do that. */
export async function previewOrgInvite(rawToken: string): Promise<InvitePreview | null> {
  const db = getDb();
  const hash = hashToken(rawToken);
  const [invite] = await db.select().from(invitation).where(eq(invitation.tokenHash, hash)).limit(1);
  if (!invite) return null;

  const [org] = await db.select({ name: organization.name }).from(organization).where(eq(organization.id, invite.organizationId)).limit(1);
  if (!org) return null;

  return {
    organizationName: org.name,
    role: invite.role as MembershipRole,
    invitedEmail: invite.email,
    status: classifyInviteStatus(invite),
  };
}

/** The shared "this invite is no longer actionable" outcomes both accept and decline can report -- everything except each function's own success case and the shared email_mismatch/not_found cases. */
export type InviteTerminalStatus = "expired" | "already_accepted" | "declined" | "revoked" | "canceled" | "unavailable";

/** Maps a non-"pending" InviteStatus (already resolved by classifyInviteStatus) to the shared terminal-status vocabulary both accept and decline report. Exhaustive by construction -- TypeScript rejects this object literal if a future InviteStatus member isn't listed as a key. */
const TERMINAL_STATUS_BY_INVITE_STATUS: Record<Exclude<InviteStatus, "pending">, InviteTerminalStatus> = {
  expired: "expired",
  accepted: "already_accepted",
  declined: "declined",
  revoked: "revoked",
  canceled: "canceled",
  unavailable: "unavailable",
};

function toTerminalStatus(status: Exclude<InviteStatus, "pending">): InviteTerminalStatus {
  return TERMINAL_STATUS_BY_INVITE_STATUS[status];
}

/** Bridges InviteTerminalStatus's action-layer vocabulary back to INVITE_STATUS_MESSAGES' InviteStatus-keyed table -- only "already_accepted" needs translating (to "accepted"'s message); every other member is spelled identically in both vocabularies. */
export function terminalStatusMessage(status: InviteTerminalStatus): string {
  if (status === "already_accepted") return INVITE_STATUS_MESSAGES.accepted;
  return INVITE_STATUS_MESSAGES[status];
}

export type AcceptInviteResult =
  | { status: "accepted"; sessionCookie: string; organizationSlug: string }
  | { status: "not_found" }
  | { status: InviteTerminalStatus }
  | { status: "email_mismatch"; invitedEmail: string };

class InviteRaceLostError extends Error {}

/**
 * Thrown only after the accept transaction has already committed (membership
 * is real and durable) -- distinguishes "the mint itself failed" from any
 * other failure so the route can respond usefully instead of surfacing an
 * unhandled 500 for a request that actually succeeded.
 */
export class SessionMintFailedError extends Error {
  constructor(
    public readonly organizationSlug: string,
    cause: unknown
  ) {
    super("Membership was granted, but minting a new session failed.", { cause });
    this.name = "SessionMintFailedError";
  }
}

/** Shared by acceptOrgInvite and declineOrgInvite: re-reads the invitation after losing a race against a concurrent writer and classifies where it landed. */
async function resolveLostRaceOutcome(inviteId: string): Promise<{ status: "not_found" } | { status: InviteTerminalStatus }> {
  const db = getDb();
  const [current] = await db.select().from(invitation).where(eq(invitation.id, inviteId)).limit(1);
  if (!current) return { status: "not_found" };
  const lost = classifyInviteStatus(current);
  // "pending" here would mean the guarded UPDATE affected 0 rows even though
  // the row is still pending -- shouldn't be reachable (nothing else un-sets
  // a non-pending status back to pending), but fall back to "unavailable"
  // rather than lying with a specific reason.
  if (lost === "pending") return { status: "unavailable" };
  return { status: toTerminalStatus(lost) };
}

/**
 * Deliberately NOT mirroring the claim flow's "always overwrite whatever
 * session is active" behavior -- claim only ever grants access to your own
 * already-issued certificates (low stakes), but an invite can grant
 * `organizer` (real write access to someone else's org). If a different
 * identity is already signed in, this returns email_mismatch instead of
 * silently switching the browser's session out from under them.
 *
 * The status transition (pending -> accepted) is the FIRST write, done as an
 * atomic `UPDATE ... WHERE status = 'pending'` inside a transaction -- not
 * the last write, unconditionally, like the original version of this
 * function. Once declineOrgInvite exists as a second writer to this same
 * column, an unconditional final write here could silently stomp a
 * concurrent decline back to "accepted" (the decline commits first, this
 * function's stale in-memory `invite.status` read doesn't know that, and its
 * old unconditional UPDATE would win anyway). Wrapping the claim +
 * user-resolution + member-insert in one transaction also means any failure
 * after the claim rolls the status back to 'pending' too, so a failed accept
 * remains genuinely retryable instead of stranding an "accepted" invite with
 * no membership row.
 */
export async function acceptOrgInvite(rawToken: string, currentSessionEmail: string | null): Promise<AcceptInviteResult> {
  const db = getDb();
  const hash = hashToken(rawToken);
  const [invite] = await db.select().from(invitation).where(eq(invitation.tokenHash, hash)).limit(1);
  if (!invite) return { status: "not_found" };

  const initialStatus = classifyInviteStatus(invite);
  if (initialStatus !== "pending") {
    return { status: toTerminalStatus(initialStatus) };
  }

  if (currentSessionEmail && currentSessionEmail.toLowerCase() !== invite.email.toLowerCase()) {
    return { status: "email_mismatch", invitedEmail: invite.email };
  }

  try {
    const { targetUserId, org } = await db.transaction(async (tx) => {
      // Atomic claim: re-checks status under a row lock AND performs the
      // transition in one statement. Postgres holds this UPDATE's row lock
      // until commit/rollback, so a concurrent decline's own guarded UPDATE
      // (or a second concurrent accept) blocks here, then re-evaluates its
      // WHERE against the committed value and correctly affects 0 rows if
      // it lost the race.
      const [claimed] = await tx
        .update(invitation)
        .set({ status: "accepted" })
        .where(and(eq(invitation.id, invite.id), eq(invitation.status, "pending")))
        .returning();
      if (!claimed) throw new InviteRaceLostError();

      // Independent reads (different tables, neither depends on the other's
      // result) -- run in parallel rather than as two sequential round trips.
      const [[org], [existing]] = await Promise.all([
        tx.select().from(organization).where(eq(organization.id, invite.organizationId)).limit(1),
        tx.select().from(user).where(sql`lower(${user.email}) = ${invite.email}`).limit(1),
      ]);
      // Effectively unreachable: invitation.organizationId has ON DELETE
      // CASCADE, so the org can't be deleted while this invitation row
      // (which we just successfully updated) still exists.
      if (!org) throw new Error(`accept: organization ${invite.organizationId} vanished mid-transaction`);

      // Race-safe get-or-create, same pattern used throughout this codebase
      // (claims/service.ts) for "identity established via our own token, not
      // Better Auth's sign-up flow".
      let targetUserId = existing?.id;
      if (!targetUserId) {
        const [inserted] = await tx.insert(user).values({ email: invite.email }).onConflictDoNothing().returning();
        targetUserId = inserted?.id ?? (await tx.select().from(user).where(sql`lower(${user.email}) = ${invite.email}`).limit(1))[0]?.id;
        if (!targetUserId) throw new Error(`Failed to create or find user for email: ${invite.email}`);
      }

      // member_org_user_unique's onConflictDoNothing still matters here even
      // under the row lock above: it protects against a *stale* invite to
      // someone who already joined this org through a different invite/path
      // entirely, not against a concurrent accept of this same invite (the
      // status guard above already serializes those).
      await tx
        .insert(member)
        .values({ organizationId: invite.organizationId, userId: targetUserId, role: invite.role, invitedByUserId: invite.inviterId })
        .onConflictDoNothing();

      return { targetUserId, org };
    });

    // Session mint deliberately happens AFTER commit, not inside the
    // transaction: if minting fails, the membership is real and durable, and
    // the user can just log in normally -- a mint failure must never roll
    // back a legitimately-granted membership. Wrapped in its own try/catch so
    // a mint failure is reported as SessionMintFailedError (carrying the org
    // slug) rather than looking identical to a failure inside the
    // transaction below.
    try {
      const sessionCookie = await mintSessionCookieForUserId(targetUserId);
      return { status: "accepted", sessionCookie, organizationSlug: org.slug };
    } catch (mintErr) {
      throw new SessionMintFailedError(org.slug, mintErr);
    }
  } catch (err) {
    if (err instanceof InviteRaceLostError) {
      return await resolveLostRaceOutcome(invite.id);
    }
    throw err;
  }
}

export type DeclineInviteResult =
  | { status: "declined" }
  | { status: "not_found" }
  | { status: Exclude<InviteTerminalStatus, "declined"> }
  | { status: "email_mismatch"; invitedEmail: string };

/**
 * Mirrors acceptOrgInvite's read/validate steps but needs no transaction --
 * a single conditional UPDATE with no side effects beyond the status flip is
 * already fully atomic. Re-declining an already-declined invite returns
 * {status: "declined"} too (idempotent, not an error) -- unlike accept,
 * decline has no side effect to duplicate, so there's no reason to make a
 * double-click or a second tab's decline attempt look like a failure.
 */
export async function declineOrgInvite(rawToken: string, currentSessionEmail: string | null): Promise<DeclineInviteResult> {
  const db = getDb();
  const hash = hashToken(rawToken);
  const [invite] = await db.select().from(invitation).where(eq(invitation.tokenHash, hash)).limit(1);
  if (!invite) return { status: "not_found" };

  const initialStatus = classifyInviteStatus(invite);
  if (initialStatus === "declined") return { status: "declined" }; // idempotent: already declined, not an error
  if (initialStatus !== "pending") {
    return { status: toTerminalStatus(initialStatus) as Exclude<InviteTerminalStatus, "declined"> };
  }

  if (currentSessionEmail && currentSessionEmail.toLowerCase() !== invite.email.toLowerCase()) {
    return { status: "email_mismatch", invitedEmail: invite.email };
  }

  const [declined] = await db
    .update(invitation)
    .set({ status: "declined" })
    .where(and(eq(invitation.id, invite.id), eq(invitation.status, "pending")))
    .returning();
  if (!declined) {
    // Lost a race against a concurrent accept between the read above and this write.
    const outcome = await resolveLostRaceOutcome(invite.id);
    if (outcome.status === "not_found") return outcome;
    if (outcome.status === "declined") return { status: "declined" }; // the "concurrent accept" turned out to be a concurrent decline instead -- also fine, idempotent
    return { status: outcome.status as Exclude<InviteTerminalStatus, "declined"> };
  }
  return { status: "declined" };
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
