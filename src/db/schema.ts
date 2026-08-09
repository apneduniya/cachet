import { sql } from "drizzle-orm";
import { bigint, boolean, index, integer, jsonb, pgEnum, pgTable, text, timestamp, unique, uniqueIndex } from "drizzle-orm/pg-core";
import { ulid } from "ulid";

const id = () => text("id").primaryKey().$defaultFn(() => ulid());
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const deliveryStatusEnum = pgEnum("delivery_status", [
  "QUEUED",
  "SENDING",
  "SENT",
  "FAILED",
  "BOUNCED",
  "REVIEW",
]);
export const magicTokenPurposeEnum = pgEnum("magic_token_purpose", ["login", "claim"]);

export const organization = pgTable("organization", {
  id: id(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  linkedinOrganizationId: text("linkedin_organization_id"), // additionalField, per betterAuth.ts's organization plugin config
  linkedinOrganizationName: text("linkedin_organization_name"), // additionalField, ditto
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(), // Better Auth's core organization schema expects this field to exist even though it's not required
});

/** Columns beyond id/email/name/createdAt/lastOrgId exist only because Better Auth's core schema requires them (see betterAuth.ts) -- unused by app logic otherwise. */
export const user = pgTable(
  "user",
  {
    id: id(),
    email: text("email").notNull(),
    name: text("name"),
    emailVerified: boolean("email_verified").notNull().default(false),
    image: text("image"),
    /**
     * The last /orgs/<slug> page this user actually visited, durable across
     * devices/cookie clears (unlike the cachet_last_org cookie proxy.ts also
     * sets, which is only a same-device fast path -- see
     * resolvePostLoginDestination for the read order). ON DELETE SET NULL:
     * losing this is just "show the /orgs picker once more", not worth
     * blocking an org deletion over.
     */
    lastOrgId: text("last_org_id").references(() => organization.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("user_email_unique_idx").on(sql`lower(${t.email})`)]
);

/** Better Auth's session store -- DB-backed by design (see session.cookieCache in betterAuth.ts for why this isn't a read on every request). */
export const session = pgTable("session", {
  id: id(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  token: text("token").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Better Auth's core schema requires this table exist even though this app has no OAuth/password providers -- stays empty in practice. */
export const account = pgTable("account", {
  id: id(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
  scope: text("scope"),
  password: text("password"),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Better Auth's generic token-verification store -- the magic-link plugin stores its (hashed) tokens here. */
export const verification = pgTable("verification", {
  id: id(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Backs rateLimit.storage:"database" in betterAuth.ts -- not one of Better Auth's "core" tables, easy to forget. */
export const rateLimit = pgTable("rate_limit", {
  id: id(),
  key: text("key").notNull(),
  count: integer("count").notNull().default(0),
  // Plain epoch-millis number, NOT a Date/timestamp -- confirmed against
  // Better Auth's own core schema (@better-auth/core/db/schema/rate-limit):
  // `lastRequest: z.ZodNumber`. A `timestamp` column here throws at runtime
  // (Drizzle's timestamp mapper calls .toISOString() on the JS value).
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
});

export const event = pgTable(
  "event",
  {
    id: id(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => user.id),
    name: text("name").notNull(),
    // Not globally unique -- unique per organization instead (see the index
    // below). Two different orgs sharing one deployment must each be able to
    // use e.g. "hacksprint-2026" without colliding. Never used for
    // lookup/routing today (that's always event.id); kept for a possible
    // future slug-keyed public page.
    slug: text("slug").notNull(),
    /** R2 object key for the uploaded certificate template image. Null until uploaded. */
    templateImageKey: text("template_image_key"),
    templatePageWidthPt: integer("template_page_width_pt"),
    templatePageHeightPt: integer("template_page_height_pt"),
    /**
     * Field placements in PDF-point space (already converted from the editor's
     * DOM space via lib/pdf/coordinates.ts at save time — never store raw DOM
     * coordinates here).
     */
    templateFields: jsonb("template_fields").notNull().default(sql`'[]'::jsonb`),
    /**
     * Set every time a dry run completes; cleared whenever the template image,
     * field placement, or participant list changes. Approval requires this to
     * be set, so an organizer can never approve a preview that doesn't reflect
     * the current template/fields/participants.
     */
    lastDryRunAt: timestamp("last_dry_run_at", { withTimezone: true }),
    /** Gate: bulk generation is blocked until an organizer approves a dry run. Cleared by the same changes that clear lastDryRunAt. */
    dryRunApprovedAt: timestamp("dry_run_approved_at", { withTimezone: true }),
    dryRunApprovedByUserId: text("dry_run_approved_by_user_id").references(() => user.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("event_org_slug_unique_idx").on(t.organizationId, t.slug)]
);

export const stamp = pgTable(
  "stamp",
  {
    id: id(),
    eventId: text("event_id")
      .notNull()
      .references(() => event.id, { onDelete: "cascade" }),
    /** e.g. "participant" (the default everyone gets), "winner", "speaker", "mentor", "volunteer", "organizer". Earned only — no cosmetic per-person variants. */
    earnedRole: text("earned_role").notNull().default("participant"),
    label: text("label").notNull(),
    imageKey: text("image_key").notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique("stamp_event_role_unique").on(t.eventId, t.earnedRole)]
);

export const participant = pgTable(
  "participant",
  {
    id: id(),
    eventId: text("event_id")
      .notNull()
      .references(() => event.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    email: text("email").notNull(),
    stampId: text("stamp_id").references(() => stamp.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("participant_event_email_unique_idx").on(t.eventId, sql`lower(${t.email})`)]
);

export const certificate = pgTable(
  "certificate",
  {
    id: id(), // this is the cert_id embedded in the PDF and used in /verify/:certId
    eventId: text("event_id")
      .notNull()
      .references(() => event.id, { onDelete: "cascade" }),
    participantId: text("participant_id")
      .notNull()
      .references(() => participant.id, { onDelete: "cascade" }),
    r2Key: text("r2_key").notNull(),
    issuedAt: createdAt(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [unique("certificate_participant_unique").on(t.participantId)]
);

/**
 * A participant who can never be generated as-is (e.g. a name pdf-lib's
 * standard fonts can't encode) is recorded here durably so the generation
 * batch's "pending" query stops reselecting them forever. Without this, a
 * cluster of unencodable names permanently blocks every participant behind
 * them in id order -- see generateCertificatesBatch.
 */
export const generationSkip = pgTable(
  "generation_skip",
  {
    id: id(),
    participantId: text("participant_id")
      .notNull()
      .references(() => participant.id, { onDelete: "cascade" }),
    reason: text("reason").notNull(),
    skippedAt: createdAt(),
  },
  (t) => [unique("generation_skip_participant_unique").on(t.participantId)]
);

export const delivery = pgTable(
  "delivery",
  {
    id: id(),
    certificateId: text("certificate_id")
      .notNull()
      .references(() => certificate.id, { onDelete: "cascade" }),
    status: deliveryStatusEnum("status").notNull().default("QUEUED"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    provider: text("provider"),
    providerMessageId: text("provider_message_id"),
    /** Set right before the provider call, cleared on terminal state. Used to detect a worker that died mid-send — see lib/queue. */
    claimedByWorkerId: text("claimed_by_worker_id"),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    unique("delivery_certificate_unique").on(t.certificateId),
    index("delivery_status_idx").on(t.status),
  ]
);

export const claim = pgTable(
  "claim",
  {
    id: id(),
    participantId: text("participant_id")
      .notNull()
      .references(() => participant.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** Unlisted by default — the plan's Album privacy rule. Publishing is an explicit user action. */
    published: boolean("published").notNull().default(false),
    claimedAt: createdAt(),
  },
  (t) => [unique("claim_participant_unique").on(t.participantId)]
);

export const magicToken = pgTable(
  "magic_token",
  {
    id: id(),
    /** SHA-256 of the raw token — the raw value only ever exists in the emailed link, never at rest. */
    tokenHash: text("token_hash").notNull().unique(),
    email: text("email").notNull(),
    purpose: magicTokenPurposeEnum("purpose").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("magic_token_email_idx").on(t.email)]
);

/**
 * Better Auth's Organization plugin owns this table. One row per (org, user)
 * -- a user can belong to many orgs, an org has many members. `role` is
 * Better Auth's own free-form TEXT field (not a DB enum -- the plugin has no
 * concept of a fixed role enum), constrained to exactly this app's two roles
 * via the CHECK below; `invitedByUserId` is an additionalField (null means
 * "founding member, joined by creating the org"), mirroring what the old
 * hand-rolled `membership` table tracked. `role` is updated in place on
 * promote/demote, never a second row for the same (org, user) pair.
 */
export const member = pgTable(
  "member",
  {
    id: id(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: text("role").notNull().default("member"),
    invitedByUserId: text("invited_by_user_id").references(() => user.id), // additionalField
    createdAt: createdAt(),
  },
  (t) => [
    unique("member_org_user_unique").on(t.organizationId, t.userId),
    sql`CHECK (role IN ('member', 'organizer'))`,
  ]
);

/**
 * Better Auth's Organization plugin owns this table -- but its own
 * `acceptInvitation` is capability-by-id + session-gated, not bearer-token
 * (its docs: "opaque/UUID invitation IDs [are] treated as sufficiently
 * unguessable proof"). This app needs a brand-new invitee (no session yet)
 * to accept via a mailed link, and prefers not to treat this row's own
 * (potentially-logged) id as the secret -- so `tokenHash` is an
 * additionalField, generated via the same generateMagicToken/hashToken
 * helpers as login/claim tokens, and every accept goes through a custom
 * token-hash lookup (see lib/auth/organizationCustomLogic.ts) rather than
 * Better Auth's own session-gated acceptInvitation.
 */
export const invitation = pgTable(
  "invitation",
  {
    id: id(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    role: text("role").notNull(),
    status: text("status").notNull().default("pending"),
    tokenHash: text("token_hash").notNull().unique(), // additionalField
    inviterId: text("inviter_id")
      .notNull()
      .references(() => user.id),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    // Load-bearing, not decorative: makes two concurrent first-time invites
    // to the same email race-safe. A plain check-then-insert only protects
    // the *update* path on re-invite -- both racers landing on the same
    // existing row -- not the very first insert, where two racers see no
    // existing row and would otherwise both insert.
    uniqueIndex("invitation_pending_unique")
      .on(t.organizationId, sql`lower(${t.email})`)
      .where(sql`${t.status} = 'pending'`),
    sql`CHECK (role IN ('member', 'organizer'))`,
  ]
);
