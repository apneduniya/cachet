-- rate_limit.last_request is a plain epoch-millis number in Better Auth's
-- own schema (z.ZodNumber), not a Date/timestamp -- the original migration
-- got this wrong (see schema.ts's comment). The table is brand new and
-- empty in every environment this has been deployed to, so a hard column
-- swap (drop + re-add) is safe here; a table with real data would need
-- USING extract(epoch from last_request) * 1000 instead.
ALTER TABLE "rate_limit" DROP COLUMN "last_request";
ALTER TABLE "rate_limit" ADD COLUMN "last_request" bigint NOT NULL;
