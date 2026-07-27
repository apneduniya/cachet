import { jwtVerify, SignJWT } from "jose";
import type { cookies } from "next/headers";

const SESSION_COOKIE_NAME = "cachet_session";
const SESSION_TTL = "30d";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;

type CookieStore = Awaited<ReturnType<typeof cookies>>;

/**
 * Deliberately just identity, no role and no org/membership info. This JWT is
 * stateless with a 30-day TTL and never re-checked against the DB -- baking a
 * role or membership snapshot in here would mean someone demoted or removed
 * from an org keeps their old access for up to 30 days. Every org-scoped
 * action instead does a live per-request lookup against the `membership`
 * table (see withOrgMembership) so revocation is immediate.
 */
export interface SessionPayload {
  userId: string;
  email: string;
}

function getSecretKey(): Uint8Array {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("Missing required env var: SESSION_SECRET");
  return new TextEncoder().encode(secret);
}

export async function createSessionToken(payload: SessionPayload): Promise<string> {
  return new SignJWT({ ...payload })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(SESSION_TTL)
    .sign(getSecretKey());
}

export async function verifySessionToken(token: string): Promise<SessionPayload | null> {
  try {
    const { payload } = await jwtVerify(token, getSecretKey());
    if (typeof payload.userId !== "string" || typeof payload.email !== "string") return null;
    return { userId: payload.userId, email: payload.email };
  } catch {
    return null; // expired, tampered, or malformed -- all treated as "not logged in"
  }
}

/** Was duplicated verbatim at both places a session gets minted (login, claim) -- now one place to change if these attributes ever need to. */
export function setSessionCookie(cookieStore: CookieStore, token: string): void {
  cookieStore.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });
}

/** Inverse of setSessionCookie -- used by the logout route. Same attributes (a mismatched path/sameSite would silently fail to clear the cookie the browser actually holds). */
export function clearSessionCookie(cookieStore: CookieStore): void {
  cookieStore.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
}

export { SESSION_COOKIE_NAME };
