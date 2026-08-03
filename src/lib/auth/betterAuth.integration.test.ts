import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getDb, type Database } from "../../db";
import { user, verification } from "../../db/schema";
import { auth } from "./betterAuth";
import { mintSessionCookieForUserId } from "./mintSession";

/** Mirrors the pattern used by the recent live-testing pass: MAIL_PROVIDER=dev writes real files, read the newest one back instead of intercepting the send call. */
function latestDevEmailUrlFor(recipientEmail: string): string {
  const dir = join(process.cwd(), ".local/emails");
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => ({ f, mtime: statSync(join(dir, f)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  for (const { f } of files) {
    const body = JSON.parse(readFileSync(join(dir, f), "utf8")) as { to: { email: string }; text: string };
    if (body.to.email === recipientEmail) {
      const match = body.text.match(/(https?:\/\/\S+)/);
      if (match) return match[1];
    }
  }
  throw new Error(`No dev-mail file found addressed to "${recipientEmail}"`);
}

const hasDb = !!process.env.DATABASE_URL;
const describeIfDb = hasDb ? describe : describe.skip;

function cookieValueFromSetCookie(setCookieHeader: string): string {
  return setCookieHeader.split(";")[0];
}

describeIfDb("Better Auth core wiring (live Postgres) -- Phase 0 spike", () => {
  let db: Database;

  beforeEach(async () => {
    db = getDb();
    process.env.APP_BASE_URL = "https://cachet.example";
    await db.execute(
      sql`TRUNCATE TABLE rate_limit, verification, account, session, "user" RESTART IDENTITY CASCADE`
    );
  });

  afterAll(async () => {
    await db.execute(
      sql`TRUNCATE TABLE rate_limit, verification, account, session, "user" RESTART IDENTITY CASCADE`
    );
  });

  describe("magic-link sign-in -> verify -> getSession round trip", () => {
    it("auto-creates a user on first sign-in and mints a working session", async () => {
      const email = `spike-${Math.random()}@example.edu`;
      const signInResult = await auth.api.signInMagicLink({ body: { email }, headers: new Headers() });
      expect(signInResult.status).toBe(true);

      // Confirm storeToken:"hashed" is actually honored -- identifier is the
      // (hashed, per storeToken:"hashed") token itself, never the plaintext
      // raw token that only ever exists in the emailed link (verified via
      // source: magic-link/index.mjs's createVerificationValue call passes
      // `identifier: storedToken`, the already-hashed value).
      const [verificationRow] = await db.select().from(verification).orderBy(sql`${verification.createdAt} DESC`).limit(1);
      expect(verificationRow).toBeDefined();
      expect(verificationRow.identifier).not.toContain(email); // identifier is a hash, not the raw token or email
      const storedValue = JSON.parse(verificationRow.value) as { email?: string };
      expect(storedValue.email).toBe(email);

      // Sign-in only sends the link -- user creation happens at verify time.
      const verifyUrl = latestDevEmailUrlFor(email);
      const token = new URL(verifyUrl).searchParams.get("token");
      expect(token).toBeTruthy();

      const verifyResult = await auth.api.magicLinkVerify({ query: { token: token! }, headers: new Headers(), asResponse: true });
      expect(verifyResult.status).toBeLessThan(400);
      const sessionCookie = verifyResult.headers.get("set-cookie");
      expect(sessionCookie).toBeTruthy();

      // Confirm auto-create-on-first-login happened.
      const [userRow] = await db.select().from(user).where(sql`lower(${user.email}) = ${email.toLowerCase()}`);
      expect(userRow).toBeDefined();
      expect(userRow.name).toBeTruthy(); // databaseHooks.user.create.before fallback (email-prefix) must have applied

      // The session this real sign-in flow minted must be recognized by getSession, same as mintSessionCookieForUserId's.
      const sessionResult = await auth.api.getSession({ headers: new Headers({ cookie: sessionCookie!.split(";")[0] }) });
      expect(sessionResult?.user?.id).toBe(userRow.id);
    });
  });

  describe("mintSessionCookieForUserId spike (blocking gate)", () => {
    it("a hand-minted session round-trips through auth.api.getSession identically to a real Better-Auth session", async () => {
      const [created] = await db.insert(user).values({ email: `mint-spike-${Math.random()}@example.edu` }).returning();

      const setCookieHeader = await mintSessionCookieForUserId(created.id);
      const cookieValue = cookieValueFromSetCookie(setCookieHeader);

      const result = await auth.api.getSession({ headers: new Headers({ cookie: cookieValue }) });

      expect(result?.user?.id).toBe(created.id);
      expect(result?.user?.email).toBe(created.email);
      expect(result?.session).toBeDefined();
    });

    it("rejects a request with no session cookie at all", async () => {
      const result = await auth.api.getSession({ headers: new Headers() });
      expect(result).toBeNull();
    });
  });

  describe("session TTL and cookie cache config", () => {
    it("expiresIn override took effect (30 days, not Better Auth's default)", async () => {
      const [created] = await db.insert(user).values({ email: `ttl-spike-${Math.random()}@example.edu` }).returning();
      await mintSessionCookieForUserId(created.id);

      const result = await db.execute<{ expires_at: Date; created_at: Date }>(
        sql`SELECT expires_at, created_at FROM "session" WHERE user_id = ${created.id} ORDER BY created_at DESC LIMIT 1`
      );
      const sessionRow = result.rows[0];
      const ttlDays = (new Date(sessionRow.expires_at).getTime() - new Date(sessionRow.created_at).getTime()) / (1000 * 60 * 60 * 24);
      expect(ttlDays).toBeGreaterThan(29.9);
      expect(ttlDays).toBeLessThan(30.1);
    });
  });
});
