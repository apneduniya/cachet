import { and, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "../../db";
import { membership, organization, organizationInvite, user } from "../../db/schema";
import { OrgInviteEmail } from "../../emails/OrgInviteEmail";
import { generateMagicToken, hashToken, INVITE_TOKEN_TTL_MINUTES } from "../auth/magicToken";
import type { MembershipRole } from "../auth/requireMembership";
import { createSessionToken, type SessionPayload } from "../auth/session";
import { requireEnv } from "../env";
import { getMailProviderFromEnv } from "../mail";
import { renderEmail } from "../mail/render";

export class AlreadyMemberError extends Error {}

// Cheap insurance, not exact science: without this, a mashed "invite" button
// or a scripted loop re-inviting the same already-pending email would send
// unlimited emails through the shared Brevo sender -- the per-org daily cap
// (invites/route.ts) counts by createdAt, which only a genuinely fresh
// invite row changes; a plain re-invite is an UPDATE, so it wouldn't move
// that count at all without this. Bumping createdAt on every allowed resend
// is what makes it actually count against that cap.
//
// A resend within the window is a silent no-op, not an error: this can't be
// told apart from the losing half of a genuine concurrent double-invite (see
// the concurrent-first-invite race test below, which requires both racers to
// resolve cleanly), so erroring here would reject a legitimate race, not
// just a deliberate resend. Silently skipping also means a genuine race now
// sends exactly one email instead of two competing ones with different
// tokens.
const RESEND_COOLDOWN_MINUTES = 1;

export interface InvitePreview {
  organizationName: string;
  role: MembershipRole;
  invitedEmail: string;
  /** false if expired/revoked/already accepted/not found -- doesn't distinguish which, same as acceptOrgInvite. */
  valid: boolean;
}

/** Read-only lookup for the confirmation page -- does NOT mark the invite accepted; only acceptOrgInvite does that. */
export async function previewOrgInvite(db: Database, rawToken: string): Promise<InvitePreview | null> {
  const hash = hashToken(rawToken);
  const [invite] = await db.select().from(organizationInvite).where(eq(organizationInvite.tokenHash, hash)).limit(1);
  if (!invite) return null;

  const [org] = await db.select({ name: organization.name }).from(organization).where(eq(organization.id, invite.organizationId)).limit(1);
  if (!org) return null;

  const valid = !invite.acceptedAt && !invite.revokedAt && invite.expiresAt.getTime() >= Date.now();
  return { organizationName: org.name, role: invite.role, invitedEmail: invite.email, valid };
}

/**
 * Creates (or refreshes, if one's already pending) an invite for `email` to
 * join `organizationId` with `role`, and emails it. Re-inviting an email with
 * an existing pending invite updates that row's token/expiry in place
 * instead of inserting a duplicate -- the partial unique index on
 * (organizationId, lower(email)) WHERE pending (schema.ts) is what makes the
 * very first insert race-safe; this lookup is what makes a later re-invite
 * an update, not a second row.
 */
export async function createOrgInvite(
  db: Database,
  organizationId: string,
  email: string,
  role: MembershipRole,
  invitedByUserId: string
): Promise<{ sent: boolean }> {
  const normalizedEmail = email.trim().toLowerCase();

  const [org] = await db.select().from(organization).where(eq(organization.id, organizationId)).limit(1);
  if (!org) throw new Error(`Organization not found: ${organizationId}`);

  // Inviting someone already in the org (by email, not userId -- they may
  // not even have a user row yet) is a no-op error, not a new invite.
  const [existingUser] = await db
    .select({ id: user.id })
    .from(user)
    .where(sql`lower(${user.email}) = ${normalizedEmail}`)
    .limit(1);
  if (existingUser) {
    const [existingMembership] = await db
      .select({ id: membership.id })
      .from(membership)
      .where(and(eq(membership.organizationId, organizationId), eq(membership.userId, existingUser.id)))
      .limit(1);
    if (existingMembership) throw new AlreadyMemberError(`${email} is already a member of this organization.`);
  }

  const { raw, hash } = generateMagicToken();
  const expiresAt = new Date(Date.now() + INVITE_TOKEN_TTL_MINUTES * 60 * 1000);

  const [existingInvite] = await db
    .select({ id: organizationInvite.id, createdAt: organizationInvite.createdAt })
    .from(organizationInvite)
    .where(
      and(
        eq(organizationInvite.organizationId, organizationId),
        sql`lower(${organizationInvite.email}) = ${normalizedEmail}`,
        isNull(organizationInvite.acceptedAt),
        isNull(organizationInvite.revokedAt)
      )
    )
    .limit(1);

  if (existingInvite) {
    const msSinceLastSent = Date.now() - existingInvite.createdAt.getTime();
    // see RESEND_COOLDOWN_MINUTES's own comment for why this is a no-op, not
    // a throw -- `sent: false` lets the caller tell a real send apart from
    // this, instead of the UI reporting "Invite sent." either way.
    if (msSinceLastSent < RESEND_COOLDOWN_MINUTES * 60 * 1000) return { sent: false };

    // createdAt doubles as "last sent at" here, refreshed on every allowed
    // resend -- see RESEND_COOLDOWN_MINUTES's own comment for why.
    await db
      .update(organizationInvite)
      .set({ tokenHash: hash, role, expiresAt, invitedByUserId, createdAt: sql`now()` })
      .where(eq(organizationInvite.id, existingInvite.id));
  } else {
    try {
      await db
        .insert(organizationInvite)
        .values({ organizationId, email: normalizedEmail, role, tokenHash: hash, invitedByUserId, expiresAt });
    } catch {
      // Lost a race with a concurrent first-invite of the same email -- the
      // pending row exists now (created by the other caller), update it
      // instead of crashing. Same pattern as claims/service.ts's
      // concurrent-claim skip.
      const [nowExisting] = await db
        .select({ id: organizationInvite.id })
        .from(organizationInvite)
        .where(
          and(
            eq(organizationInvite.organizationId, organizationId),
            sql`lower(${organizationInvite.email}) = ${normalizedEmail}`,
            isNull(organizationInvite.acceptedAt),
            isNull(organizationInvite.revokedAt)
          )
        )
        .limit(1);
      if (!nowExisting) throw new Error(`Failed to create or find pending invite for ${normalizedEmail}`);
      await db
        .update(organizationInvite)
        .set({ tokenHash: hash, role, expiresAt, invitedByUserId })
        .where(eq(organizationInvite.id, nowExisting.id));
    }
  }

  const acceptUrl = `${requireEnv("APP_BASE_URL")}/orgs/invites/${raw}`;
  const { html, text } = await renderEmail(OrgInviteEmail({ organizationName: org.name, role, acceptUrl }));
  const provider = getMailProviderFromEnv();
  await provider.send({
    to: { email: normalizedEmail },
    subject: `You're invited to join ${org.name} on Cachet`,
    html,
    text,
  });
  return { sent: true };
}

export type AcceptInviteResult =
  | { status: "accepted"; sessionToken: string; organizationSlug: string }
  | { status: "invalid_or_expired" }
  | { status: "email_mismatch"; invitedEmail: string };

/**
 * Deliberately NOT mirroring verifyClaimToken's "always overwrite whatever
 * session is active" behavior -- claim can only ever grant access to your
 * own already-issued certificates (low stakes), but an invite can grant
 * `organizer` (real write access to someone else's org). If a different
 * identity is already signed in, this returns email_mismatch instead of
 * silently switching the browser's session out from under them.
 *
 * Failures collapse to invalid_or_expired regardless of the exact reason
 * (not found / already accepted / revoked / expired) -- same
 * never-distinguish-why philosophy as verifyLoginToken/verifyClaimToken.
 */
export async function acceptOrgInvite(
  db: Database,
  rawToken: string,
  currentSession: SessionPayload | null
): Promise<AcceptInviteResult> {
  const hash = hashToken(rawToken);
  const [invite] = await db.select().from(organizationInvite).where(eq(organizationInvite.tokenHash, hash)).limit(1);
  if (!invite || invite.acceptedAt || invite.revokedAt || invite.expiresAt.getTime() < Date.now()) {
    return { status: "invalid_or_expired" };
  }

  if (currentSession && currentSession.email.toLowerCase() !== invite.email.toLowerCase()) {
    return { status: "email_mismatch", invitedEmail: invite.email };
  }

  const [org] = await db.select().from(organization).where(eq(organization.id, invite.organizationId)).limit(1);
  if (!org) return { status: "invalid_or_expired" }; // org gone between invite and accept -- treat as expired, not a crash

  let targetUser: { id: string; email: string } | undefined = currentSession
    ? { id: currentSession.userId, email: currentSession.email }
    : undefined;
  if (!targetUser) {
    const [existing] = await db.select().from(user).where(sql`lower(${user.email}) = ${invite.email}`).limit(1);
    if (existing) {
      targetUser = existing;
    } else {
      // Race-safe get-or-create: a concurrent double-accept of the same
      // brand-new-email token (double click, two tabs) can have both callers
      // see "no existing user" here -- onConflictDoNothing + a re-select is
      // what makes this a no-op instead of an unhandled unique-constraint
      // crash. Same pattern the deleted getOrCreateDefaultOrganization used.
      const [inserted] = await db.insert(user).values({ email: invite.email }).onConflictDoNothing().returning();
      if (inserted) {
        targetUser = inserted;
      } else {
        const [nowExisting] = await db.select().from(user).where(sql`lower(${user.email}) = ${invite.email}`).limit(1);
        if (!nowExisting) throw new Error(`Failed to create or find user for email: ${invite.email}`);
        targetUser = nowExisting;
      }
    }
  }

  // onConflictDoNothing: a concurrent double-accept of the same token (double
  // click, two tabs) lands here twice with the same (org, user) pair --
  // harmless no-op on the second insert, matching membership_org_user_unique.
  await db
    .insert(membership)
    .values({ organizationId: invite.organizationId, userId: targetUser.id, role: invite.role, invitedByUserId: invite.invitedByUserId })
    .onConflictDoNothing();
  await db.update(organizationInvite).set({ acceptedAt: sql`now()` }).where(eq(organizationInvite.id, invite.id));

  const payload: SessionPayload = { userId: targetUser.id, email: targetUser.email };
  const sessionToken = await createSessionToken(payload);
  return { status: "accepted", sessionToken, organizationSlug: org.slug };
}
