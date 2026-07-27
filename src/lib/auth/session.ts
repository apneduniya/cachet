import { jwtVerify, SignJWT } from "jose";
import type { cookies } from "next/headers";

const SESSION_COOKIE_NAME = "cachet_session";
const SESSION_TTL = "30d";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;

type CookieStore = Awaited<ReturnType<typeof cookies>>;

export interface SessionPayload {
  userId: string;
  email: string;
  role: "organizer" | "participant";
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
    if (payload.role !== "organizer" && payload.role !== "participant") return null;
    return { userId: payload.userId, email: payload.email, role: payload.role };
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
