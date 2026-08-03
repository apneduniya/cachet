-- Replaces the hand-rolled membership/organization_invite tables with the
-- shape Better Auth's Organization plugin expects (member/invitation),
-- written by hand rather than via `drizzle-kit generate` because the rename
-- detection prompt requires an interactive TTY. Safe to drop-and-recreate in
-- this dev/test environment; the real production cutover goes through
-- scripts/migrate-to-better-auth.ts instead of a schema migration alone.

DROP TABLE IF EXISTS "organization_invite" CASCADE;
DROP TABLE IF EXISTS "membership" CASCADE;
DROP TYPE IF EXISTS "public"."membership_role";

CREATE TABLE "member" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL REFERENCES "public"."organization"("id") ON DELETE cascade,
	"user_id" text NOT NULL REFERENCES "public"."user"("id") ON DELETE cascade,
	"role" text DEFAULT 'member' NOT NULL,
	"invited_by_user_id" text REFERENCES "public"."user"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_org_user_unique" UNIQUE("organization_id","user_id"),
	CONSTRAINT "member_role_check" CHECK (role IN ('member', 'organizer'))
);

CREATE TABLE "invitation" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL REFERENCES "public"."organization"("id") ON DELETE cascade,
	"email" text NOT NULL,
	"role" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"token_hash" text NOT NULL UNIQUE,
	"inviter_id" text NOT NULL REFERENCES "public"."user"("id"),
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invitation_role_check" CHECK (role IN ('member', 'organizer'))
);
CREATE UNIQUE INDEX "invitation_pending_unique" ON "invitation" USING btree ("organization_id", lower("email")) WHERE status = 'pending';

ALTER TABLE "organization" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;