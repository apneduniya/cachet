import { eq, sql } from "drizzle-orm";
import { getDb } from "../../db";
import { magicToken, user } from "../../db/schema";
import { requireEnv } from "../env";
import { getMailProviderFromEnv } from "../mail";
import { renderEmail } from "../mail/render";
import { MagicLinkEmail } from "../../emails/MagicLinkEmail";
import { generateMagicToken, hashToken, LOGIN_TOKEN_TTL_MINUTES } from "./magicToken";
import { createSessionToken, type SessionPayload } from "./session";

/**
 * Always succeeds from the caller's point of view, whether or not the email
 * is real — avoids leaking which addresses have accounts. Organizer status
 * is no longer decided here at all -- it's purely a live membership lookup
 * now (see withOrgMembership), so this only needs to get-or-create the user
 * row by email, nothing role-related.
 */
export async function requestLoginLink(rawEmail: string, next?: string): Promise<void> {
  const email = rawEmail.trim().toLowerCase();
  if (!email) return;

  const db = getDb();
  const existing = await db
    .select()
    .from(user)
    .where(sql`lower(${user.email}) = ${email}`)
    .limit(1);

  const userRow = existing[0] ?? (await db.insert(user).values({ email }).returning())[0];

  const { raw, hash } = generateMagicToken();
  const expiresAt = new Date(Date.now() + LOGIN_TOKEN_TTL_MINUTES * 60 * 1000);
  await db.insert(magicToken).values({ tokenHash: hash, email, purpose: "login", expiresAt });

  // `next` is echoed back into the verify link so a login triggered from a
  // deep link (e.g. /orgs/x/members) can return there instead of the generic
  // post-login default -- verify/route.ts is what actually validates it's a
  // safe same-origin path before ever redirecting to it, so no validation
  // needed here.
  const loginUrl = `${requireEnv("APP_BASE_URL")}/api/auth/verify?token=${encodeURIComponent(raw)}${next ? `&next=${encodeURIComponent(next)}` : ""}`;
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

  const payload: SessionPayload = { userId: userRow.id, email: userRow.email };
  return { sessionToken: await createSessionToken(payload), payload };
}
