import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

/**
 * Neon speaks the standard Postgres wire protocol, so a plain `pg` Pool
 * works — no proprietary driver needed. Use the `-pooler` hostname variant
 * of DATABASE_URL in serverless deployments (Vercel functions), since Neon's
 * PgBouncer pool is what keeps concurrent function invocations from
 * exhausting the underlying connection limit.
 *
 * The global-singleton pattern below is the standard workaround for Next.js
 * dev-mode hot reload creating a fresh Pool (and leaking connections) on
 * every file save.
 */
declare global {
  var __cachetPool: Pool | undefined;
}

export type Database = ReturnType<typeof drizzle<typeof schema>>;

let prodInstance: Database | undefined;

/**
 * Lazy on purpose: importing this module must never throw just because
 * DATABASE_URL isn't set yet (e.g. during `next build`, or in unit tests
 * that only need lib/ code and never touch the DB). The error only fires
 * once something actually tries to query.
 */
export function getDb(): Database {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("Missing required env var: DATABASE_URL");

  if (process.env.NODE_ENV === "production") {
    if (!prodInstance) prodInstance = drizzle(new Pool({ connectionString }), { schema });
    return prodInstance;
  }

  if (!global.__cachetPool) {
    global.__cachetPool = new Pool({ connectionString });
  }
  return drizzle(global.__cachetPool, { schema });
}

/**
 * Duck-typed on purpose, not `err instanceof DatabaseError` -- that class
 * lives in `pg-protocol`, an undeclared transitive dependency of `pg`, not
 * something this project depends on directly. If `pg`'s dependency graph
 * ever ends up with two copies of `pg-protocol` (a version bump, a
 * different lockfile resolution), `instanceof` silently stops matching and
 * a recoverable race gets rethrown as an unhandled 500 instead. Checking
 * `.code` directly is immune to that -- Postgres always sets it, regardless
 * of which class wraps the error.
 */
export function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && (err as { code?: unknown }).code === "23505";
}
