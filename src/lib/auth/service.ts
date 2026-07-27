import { eq, sql } from "drizzle-orm";
import { getDb } from "../../db";
import { magicToken, user } from "../../db/schema";
import { requireEnv } from "../env";
import { getMailProviderFromEnv } from "../mail";
import { renderEmail } from "../mail/render";
import { MagicLinkEmail } from "../../emails/MagicLinkEmail";
import { generateMagicToken, hashToken, LOGIN_TOKEN_TTL_MINUTES } from "./magicToken";
import { createSessionToken, type SessionPayload } from "./session";

function isAllowlistedOrganizer(email: string): boolean {
  const allowlist = (process.env.ORGANIZER_ALLOWLIST ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return allowlist.includes(email.toLowerCase());
}

/**
 * Always succeeds from the caller's point of view, whether or not the email
 * is real — avoids leaking which addresses have accounts. Organizer status
 * is decided by ORGANIZER_ALLOWLIST, not by anything the caller can
 * influence, and is re-checked on every login (not just first) -- someone
 * added to the allowlist after already having a participant-role account
 * would otherwise keep logging in as a participant forever, silently.
 */
export async function requestLoginLink(rawEmail: string): Promise<void> {
  const email = rawEmail.trim().toLowerCase();
  if (!email) return;

  const db = getDb();
  const existing = await db
    .select()
    .from(user)
    .where(sql`lower(${user.email}) = ${email}`)
    .limit(1);

  const shouldBeOrganizer = isAllowlistedOrganizer(email);
  let userRow = existing[0];
  if (!userRow) {
    userRow = (await db.insert(user).values({ email, role: shouldBeOrganizer ? "organizer" : "participant" }).returning())[0];
  } else if (shouldBeOrganizer && userRow.role !== "organizer") {
    [userRow] = await db.update(user).set({ role: "organizer" }).where(eq(user.id, userRow.id)).returning();
  }

  const { raw, hash } = generateMagicToken();
  const expiresAt = new Date(Date.now() + LOGIN_TOKEN_TTL_MINUTES * 60 * 1000);
  await db.insert(magicToken).values({ tokenHash: hash, email, purpose: "login", expiresAt });

  const loginUrl = `${requireEnv("APP_BASE_URL")}/api/auth/verify?token=${encodeURIComponent(raw)}`;
  const { html, text } = await renderEmail(MagicLinkEmail({ loginUrl, expiresInMinutes: LOGIN_TOKEN_TTL_MINUTES }));

  const provider = getMailProviderFromEnv();
  await provider.send({ to: { email: userRow.email }, subject: "Your Cachet sign-in link", html, text });
}

export interface VerifiedLogin {
  sessionToken: string;
  payload: SessionPayload;
}

/** Returns null for any invalid/expired/already-used/tampered token — never distinguishes why, to a caller. */
export async function verifyLoginToken(rawToken: string): Promise<VerifiedLogin | null> {
  const db = getDb();
  const hash = hashToken(rawToken);

  const [tokenRow] = await db.select().from(magicToken).where(eq(magicToken.tokenHash, hash)).limit(1);
  if (!tokenRow || tokenRow.purpose !== "login") return null;
  if (tokenRow.usedAt) return null;
  if (tokenRow.expiresAt.getTime() < Date.now()) return null;

  await db.update(magicToken).set({ usedAt: sql`now()` }).where(eq(magicToken.id, tokenRow.id));

  const [userRow] = await db
    .select()
    .from(user)
    .where(sql`lower(${user.email}) = ${tokenRow.email}`)
    .limit(1);
  if (!userRow) return null;

  const payload: SessionPayload = { userId: userRow.id, email: userRow.email, role: userRow.role };
  return { sessionToken: await createSessionToken(payload), payload };
}
