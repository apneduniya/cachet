import { eq } from "drizzle-orm";
import type { Database } from "../db";
import { organization } from "../db/schema";
import { requireEnv } from "./env";

/**
 * Single-college instance, per the concept brief: one organization,
 * identified by env config, not a multi-tenant picker. Bootstraps the row on
 * first use so there's no separate seed step.
 */
export async function getOrCreateDefaultOrganization(db: Database) {
  const name = requireEnv("ORG_NAME");
  const slug = requireEnv("ORG_SLUG");

  const [existing] = await db.select().from(organization).where(eq(organization.slug, slug)).limit(1);
  if (existing) return existing;

  try {
    const [created] = await db.insert(organization).values({ name, slug }).returning();
    return created;
  } catch {
    // Lost a race with a concurrent first request -- the row exists now, fetch it.
    const [row] = await db.select().from(organization).where(eq(organization.slug, slug)).limit(1);
    if (!row) throw new Error(`Failed to create or find organization with slug "${slug}"`);
    return row;
  }
}
