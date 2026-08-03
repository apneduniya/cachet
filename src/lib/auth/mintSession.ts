import { betterAuth } from "better-auth";
import { createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { z } from "zod";
import { getDb } from "../../db";
import { account, session, user, verification } from "../../db/schema";
import { requireEnv } from "../env";

/**
 * Mints a session for an already-resolved userId, bypassing the normal
 * magic-link token round trip -- used by acceptOrgInvite and the claim flow,
 * both of which establish identity through their own already-verified,
 * non-Better-Auth token (an org invite token, a claim token) and then need a
 * session Better Auth's own auth.api.getSession recognizes.
 *
 * Deliberately NOT part of the publicly-mounted `auth` instance
 * (src/lib/auth/betterAuth.ts) -- toNextJsHandler(auth) wires every endpoint
 * on that instance to a public HTTP path, and this endpoint accepts a raw
 * userId with no credential check of its own (the caller is trusted to have
 * already verified identity through its own token before calling this). This
 * second instance shares the same database/secret/schema, so a session it
 * creates is fully valid against the public instance's auth.api.getSession --
 * but it is never wired to any route, so it is only reachable via direct
 * in-process auth.api.* calls from this app's own server-side code.
 *
 * Verified against the installed better-auth@1.6.25 source (not assumed from
 * docs): session.token is a plain random id (internal-adapter.mjs,
 * createSession: `token: generateId(32)`); the cookie value is a SIGNED
 * wrapper around that token, written via ctx.setSignedCookie inside
 * setSessionCookie (cookies/index.mjs) -- there is no supported way to
 * construct that signed value without going through Better Auth's own
 * endpoint-context helpers, so this reuses those helpers directly rather
 * than reimplementing the signing scheme by hand.
 */
function buildInternalAuth() {
  return betterAuth({
    database: drizzleAdapter(getDb(), { provider: "pg", schema: { user, session, account, verification } }),
    secret: requireEnv("SESSION_SECRET"),
    baseURL: requireEnv("APP_BASE_URL"),
    advanced: {
      database: { generateId: false },
      cookiePrefix: "cachet",
      cookies: {
        session_token: {
          attributes: {
            httpOnly: true,
            secure: process.env.NODE_ENV === "production",
            sameSite: "lax",
            path: "/",
          },
        },
      },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 30,
    },
    plugins: [
      {
        id: "internal-session-mint",
        endpoints: {
          mintSessionForUser: createAuthEndpoint(
            "/internal/mint-session-for-user",
            { method: "POST", body: z.object({ userId: z.string() }) },
            async (ctx) => {
              const { userId } = ctx.body;
              const targetUser = await ctx.context.internalAdapter.findUserById(userId);
              if (!targetUser) throw new Error(`mintSessionForUser: no user row for id ${userId}`);
              const newSession = await ctx.context.internalAdapter.createSession(userId);
              if (!newSession) throw new Error(`mintSessionForUser: failed to create a session for user ${userId}`);
              await setSessionCookie(ctx, { session: newSession, user: targetUser });
              return ctx.json({ ok: true });
            }
          ),
        },
      },
    ],
  });
}

// Lazy for the same reason betterAuth.ts's `auth` export is lazy -- merely
// importing this module (transitively, via organizationCustomLogic.ts and
// claims/service.ts) must never construct a real DB connection/read env
// vars just because DATABASE_URL/SESSION_SECRET/APP_BASE_URL aren't set yet
// (e.g. when vitest loads every test file before deciding which to skip).
type InternalAuthInstance = ReturnType<typeof buildInternalAuth>;
let internalAuthInstance: InternalAuthInstance | undefined;
function getInternalAuth(): InternalAuthInstance {
  if (!internalAuthInstance) internalAuthInstance = buildInternalAuth();
  return internalAuthInstance;
}

/** Returns a `Set-Cookie` header value that a Next.js response can forward verbatim. */
export async function mintSessionCookieForUserId(userId: string): Promise<string> {
  const response = await getInternalAuth().api.mintSessionForUser({ body: { userId }, asResponse: true });
  const setCookie = response.headers.get("set-cookie");
  if (!setCookie) throw new Error("mintSessionCookieForUserId: no Set-Cookie header in response");
  return setCookie;
}
