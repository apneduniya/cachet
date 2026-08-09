#!/usr/bin/env bun
/**
 * One-time production cutover script: copies data from the old hand-rolled
 * `membership`/`organization_invite` tables into the shape Better Auth's
 * Organization plugin expects (`member`/`invitation`), which the app's code
 * now reads and writes exclusively.
 *
 * Preconditions (see docs/live-testing.md and the migration plan for the
 * full rollout sequence): the schema migration that CREATEs `member` and
 * `invitation` must already be applied, and -- critically for a real
 * production run -- the migration that DROPs `membership`/`organization_invite`
 * must NOT have run yet. This repo's own dev-branch migrations
 * (drizzle/0005_organization_plugin_tables.sql) drop the old tables
 * immediately, which is fine for a fresh dev/test database with no
 * historical data, but a real production cutover needs the old tables kept
 * around until this script has run successfully -- do not reuse 0005
 * verbatim against a database with real historical data.
 *
 * Idempotent and resumable: every insert is get-or-create by natural key
 * (organization.slug, (organizationId,userId) for members, tokenHash for
 * invitations), so re-running after a partial failure or to verify nothing
 * was missed is always safe.
 *
 * Not part of the app itself -- a one-shot cutover tool, matching the
 * throwaway-script conventions already established by seed-dev.ts/worker.ts
 * in this repo (dotenv usage identical to those, including the
 * shell-env-precedence fix -- see that file's own comment for why).
 */
import dotenv from "dotenv";
import { and, eq, sql } from "drizzle-orm";
import { getDb } from "../src/db";
import { invitation, member } from "../src/db/schema";
import { generateMagicToken } from "../src/lib/auth/magicToken";

const shellEnv = { ...process.env };
dotenv.config({ path: ".env" });
dotenv.config({ path: ".env.local", override: true });
Object.assign(process.env, shellEnv);

const BATCH_SIZE = 5000;

interface Counts {
  organizationsUpdated: number;
  membersInserted: number;
  membersSkipped: number;
  invitationsInserted: number;
  invitationsSkipped: number;
}

async function migrateOrganizations(db: ReturnType<typeof getDb>): Promise<number> {
  // organization.updated_at is new (Better Auth's core organization schema
  // expects it); every pre-existing row needs a value. Additive, safe to
  // re-run (WHERE updated_at IS NULL means already-migrated rows are skipped).
  const result = await db.execute(sql`UPDATE "organization" SET updated_at = now() WHERE updated_at IS NULL`);
  return result.rowCount ?? 0;
}

async function migrateMembers(db: ReturnType<typeof getDb>): Promise<{ inserted: number; skipped: number }> {
  let inserted = 0;
  let skipped = 0;
  let cursor: string | null = null;

  for (;;) {
    const rows: Array<{ id: string; organizationId: string; userId: string; role: string; invitedByUserId: string | null; createdAt: Date }> =
      (
        await db.execute<{ id: string; organization_id: string; user_id: string; role: string; invited_by_user_id: string | null; created_at: Date }>(
          sql`SELECT id, organization_id, user_id, role, invited_by_user_id, created_at FROM "membership"
              WHERE ${cursor ? sql`id > ${cursor}` : sql`true`}
              ORDER BY id LIMIT ${BATCH_SIZE}`
        )
      ).rows.map((r) => ({
        id: r.id,
        organizationId: r.organization_id,
        userId: r.user_id,
        role: r.role,
        invitedByUserId: r.invited_by_user_id,
        createdAt: r.created_at,
      }));

    if (rows.length === 0) break;
    cursor = rows[rows.length - 1].id;

    for (const row of rows) {
      const [existing] = await db
        .select({ id: member.id })
        .from(member)
        .where(and(eq(member.organizationId, row.organizationId), eq(member.userId, row.userId)));
      if (existing) {
        skipped++;
        continue;
      }
      await db.insert(member).values({
        organizationId: row.organizationId,
        userId: row.userId,
        role: row.role,
        invitedByUserId: row.invitedByUserId,
        createdAt: row.createdAt,
      });
      inserted++;
    }
  }

  return { inserted, skipped };
}

async function migrateInvitations(db: ReturnType<typeof getDb>): Promise<{ inserted: number; skipped: number }> {
  let inserted = 0;
  let skipped = 0;
  let cursor: string | null = null;

  for (;;) {
    const rows: Array<{
      id: string;
      organizationId: string;
      email: string;
      role: string;
      invitedByUserId: string;
      expiresAt: Date;
      acceptedAt: Date | null;
      revokedAt: Date | null;
      createdAt: Date;
    }> = (
      await db.execute<{
        id: string;
        organization_id: string;
        email: string;
        role: string;
        invited_by_user_id: string;
        expires_at: Date;
        accepted_at: Date | null;
        revoked_at: Date | null;
        created_at: Date;
      }>(
        sql`SELECT id, organization_id, email, role, invited_by_user_id, expires_at, accepted_at, revoked_at, created_at FROM "organization_invite"
            WHERE ${cursor ? sql`id > ${cursor}` : sql`true`}
            ORDER BY id LIMIT ${BATCH_SIZE}`
      )
    ).rows.map((r) => ({
      id: r.id,
      organizationId: r.organization_id,
      email: r.email,
      role: r.role,
      invitedByUserId: r.invited_by_user_id,
      expiresAt: r.expires_at,
      acceptedAt: r.accepted_at,
      revokedAt: r.revoked_at,
      createdAt: r.created_at,
    }));

    if (rows.length === 0) break;
    cursor = rows[rows.length - 1].id;

    for (const row of rows) {
      const [existing] = await db.select({ id: invitation.id }).from(invitation).where(eq(invitation.id, row.id));
      if (existing) {
        skipped++;
        continue;
      }

      // The old table only ever stored a hash of the invite token (the raw
      // value only ever existed in the emailed link, never at rest) -- there
      // is no way to preserve the exact old link. Already-accepted/revoked
      // rows don't need a working token at all (status alone is what
      // matters for history/audit); still-pending rows get a freshly
      // generated token, which means any already-emailed link for a
      // still-pending invite becomes dead the moment this script runs --
      // call this out explicitly alongside the session-invalidation notice
      // when communicating the cutover.
      const status = row.acceptedAt ? "accepted" : row.revokedAt ? "revoked" : "pending";
      const tokenHash = status === "pending" ? generateMagicToken().hash : `migrated-inactive-${row.id}`;

      await db.insert(invitation).values({
        id: row.id,
        organizationId: row.organizationId,
        email: row.email,
        role: row.role,
        status,
        tokenHash,
        inviterId: row.invitedByUserId,
        expiresAt: row.expiresAt,
        createdAt: row.createdAt,
      });
      inserted++;
    }
  }

  return { inserted, skipped };
}

async function main() {
  const db = getDb();
  const counts: Counts = { organizationsUpdated: 0, membersInserted: 0, membersSkipped: 0, invitationsInserted: 0, invitationsSkipped: 0 };

  counts.organizationsUpdated = await migrateOrganizations(db);

  const memberResult = await migrateMembers(db);
  counts.membersInserted = memberResult.inserted;
  counts.membersSkipped = memberResult.skipped;

  const invitationResult = await migrateInvitations(db);
  counts.invitationsInserted = invitationResult.inserted;
  counts.invitationsSkipped = invitationResult.skipped;

  console.log("Migration complete:", counts);
  console.log("\nVerify before deploying the new code:");
  console.log(`  SELECT (SELECT count(*) FROM membership) AS old_members, (SELECT count(*) FROM member) AS new_members;`);
  console.log(`  SELECT (SELECT count(*) FROM organization_invite) AS old_invites, (SELECT count(*) FROM invitation) AS new_invites;`);
  console.log("\nOnly after those counts match (and the burn-in period in the rollout plan has passed) should the old");
  console.log("membership/organization_invite tables be dropped -- keep them until then for a same-day rollback path.");
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
