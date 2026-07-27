import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, pgEnum, pgTable, text, timestamp, unique, uniqueIndex } from "drizzle-orm/pg-core";
import { ulid } from "ulid";

const id = () => text("id").primaryKey().$defaultFn(() => ulid());
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const userRoleEnum = pgEnum("user_role", ["organizer", "participant"]);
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
  linkedinOrganizationId: text("linkedin_organization_id"),
  linkedinOrganizationName: text("linkedin_organization_name"),
  createdAt: createdAt(),
});

export const user = pgTable(
  "user",
  {
    id: id(),
    email: text("email").notNull(),
    name: text("name"),
    role: userRoleEnum("role").notNull().default("participant"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("user_email_unique_idx").on(sql`lower(${t.email})`)]
);

export const event = pgTable("event", {
  id: id(),
  organizationId: text("organization_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  createdByUserId: text("created_by_user_id")
    .notNull()
    .references(() => user.id),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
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
});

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
