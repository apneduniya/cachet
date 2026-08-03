import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { magicLink, organization } from "better-auth/plugins";
import { createAccessControl } from "better-auth/plugins/access";
import { getDb } from "../../db";
import { account, invitation, member, organization as organizationTable, rateLimit, session, user, verification } from "../../db/schema";
import { requireEnv } from "../env";
import { getMailProviderFromEnv } from "../mail";
import { renderEmail } from "../mail/render";
import { MagicLinkEmail } from "../../emails/MagicLinkEmail";
import { hasReachedOrganizationCreationLimit, orgEndpointInterceptHook } from "./organizationCustomLogic";

// Exactly Cachet's two roles (member/organizer), replacing Better Auth's
// default owner/admin/member trio -- creatorRole below is typed as a plain
// `string` in the installed 1.6.25 source (confirmed by reading
// organization/types.d.ts directly; the docs show `admin|owner` but the
// actual type does not restrict it), so "organizer" is a valid value here.
const ac = createAccessControl({
  organization: ["update", "delete"],
  member: ["create", "update", "delete"],
  invitation: ["create", "cancel"],
});
const organizerRole = ac.newRole({ organization: ["update", "delete"], member: ["create", "update", "delete"], invitation: ["create", "cancel"] });
const memberRole = ac.newRole({});

function buildAuth() {
  return betterAuth({
    database: drizzleAdapter(getDb(), {
      provider: "pg",
      schema: { user, session, account, verification, organization: organizationTable, member, invitation, rateLimit },
    }),
    secret: requireEnv("SESSION_SECRET"),
    baseURL: requireEnv("APP_BASE_URL"),
    trustedOrigins: [requireEnv("APP_BASE_URL")],

    advanced: {
      // Defer to Drizzle's own $defaultFn(ulid) instead of Better Auth's default
      // ID generation, so every table in this app keeps using the same ID
      // scheme -- verified against the installed 1.6.25 types (GenerateIdFn |
      // false | "serial" | "uuid"); `false` means "use the DB/ORM default".
      database: { generateId: false },
      cookiePrefix: "cachet",
      cookies: {
        // Key MUST be the literal string Better Auth passes to createCookie()
        // internally ("session_token", snake_case) -- confirmed by reading
        // node_modules/better-auth/dist/cookies/index.mjs directly, not
        // assumed from docs. A camelCase key here silently no-ops.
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
      expiresIn: 60 * 60 * 24 * 30, // 30 days, matches the hand-rolled system's SESSION_TTL_SECONDS
      cookieCache: { enabled: true, maxAge: 60 * 5 }, // off by default in Better Auth -- opt in or every request hits Postgres
    },

    rateLimit: {
      enabled: true, // Better Auth only enables this in production by default -- force on so local/test exercise the same path
      storage: "database",
    },

    // Making the already-default behavior explicit (verified against the
    // installed @better-auth/core types): a user who signs in via magic
    // link, then later via Google with the same email, gets one account,
    // not two. Safe because magic-link verification sets emailVerified:true
    // (better-auth/dist/plugins/magic-link/index.mjs) and OAuth providers'
    // emails are independently verified by the provider -- so
    // requireLocalEmailVerified's default (true) is satisfied on both sides.
    account: {
      accountLinking: {
        enabled: true,
        trustedProviders: ["google"],
      },
    },

    databaseHooks: {
      user: {
        create: {
          // Sidesteps Better Auth's ambiguous "is name required" behavior
          // entirely, rather than depending on undocumented internal defaults.
          before: async (u) => ({ data: { ...u, name: u.name || u.email.split("@")[0] } }),
        },
      },
    },

    plugins: [
      magicLink({
        expiresIn: 60 * 15, // 900s -- default is 300s/5min; override for parity with the hand-rolled system's 15-min login TTL
        storeToken: "hashed", // matches the hand-rolled system's SHA-256-hash-only-at-rest behavior
        disableSignUp: false, // auto-create on first login -- confirmed this is the installed version's actual default, not just its docs
        sendMagicLink: async ({ email, url }) => {
          const { html, text } = await renderEmail(MagicLinkEmail({ loginUrl: url, expiresInMinutes: 15 }));
          try {
            await getMailProviderFromEnv().send({ to: { email }, subject: "Your Cachet sign-in link", html, text });
            console.log(`[auth] magic link sent to ${email}`);
          } catch (err) {
            // Never surface as an error -- matches the hand-rolled system's
            // always-200 anti-enumeration behavior on request-link.
            console.error(`[auth] magic link send failed for ${email}`, err);
          }
        },
      }),
      organization({
        ac,
        roles: { organizer: organizerRole, member: memberRole },
        creatorRole: "organizer",
        invitationExpiresIn: 60 * 60 * 24 * 7, // 7 days -- default is 48h, override for parity with the hand-rolled system's INVITE_TOKEN_TTL_MINUTES
        // Never call with resend:true anywhere in this app -- combined with
        // cancelPendingInvitationsOnReInvite below, a plain re-invite call
        // (past cooldown, see inviteInterceptHook) transparently cancels the
        // stale pending invite and creates a fresh one with a new token,
        // matching the hand-rolled system's exact resend semantics.
        cancelPendingInvitationsOnReInvite: true,
        // organizationLimit's function form returns true when the limit IS
        // reached (confirmed via source, the opposite of what the name
        // suggests) -- counts only founding-member rows in the last 24h.
        organizationLimit: async (u) => hasReachedOrganizationCreationLimit(u.id),
        schema: {
          organization: {
            additionalFields: {
              linkedinOrganizationId: { type: "string", required: false },
              linkedinOrganizationName: { type: "string", required: false },
            },
          },
          member: {
            additionalFields: {
              invitedByUserId: { type: "string", required: false },
            },
          },
          invitation: {
            additionalFields: {
              tokenHash: { type: "string", required: true },
            },
          },
        },
      }),
    ],

    // The ONLY mechanism that runs before the organization plugin's own
    // /organization/invite-member handler even starts -- organizationHooks
    // (the plugin's own before*/after* callbacks) never fire on the invite
    // resend branch at all (confirmed via source). This is where the 60s
    // resend cooldown and the 20/day rolling cap live -- see
    // organizationCustomLogic.ts. (Member promote/demote/remove bypass the
    // organization plugin's endpoints entirely instead -- see that file's
    // updateMemberRole/removeMember for why a hook alone can't make the
    // last-organizer guard atomic.)
    hooks: { before: orgEndpointInterceptHook },
  });
}

type BetterAuthInstance = ReturnType<typeof buildAuth>;
let instance: BetterAuthInstance | undefined;

/**
 * Constructing betterAuth() reads DATABASE_URL/SESSION_SECRET/APP_BASE_URL
 * immediately (via getDb()/requireEnv()) -- evaluating that at module
 * top-level would violate this codebase's established convention that
 * merely IMPORTING a module must never throw just because an env var isn't
 * set yet (see db/index.ts's own comment on getDb()). Concretely, that
 * convention is what lets `bun run test` (without DATABASE_URL) load every
 * test file and skip the DB-dependent suites individually, rather than the
 * whole process crashing at import time before any test framework code
 * even runs -- confirmed broken and fixed during this migration: importing
 * this module used to construct the instance eagerly, which crashed three
 * unrelated *.integration.test.ts files' entire module load, turning a
 * "should skip" case into a hard failure. This proxy defers construction
 * until the first actual property access (auth.api.*, auth.handler, ...),
 * by which point every real caller already has its env configured.
 */
export const auth: BetterAuthInstance = new Proxy({} as BetterAuthInstance, {
  get(_target, prop) {
    if (!instance) instance = buildAuth();
    return Reflect.get(instance, prop);
  },
  // toNextJsHandler does `"handler" in auth` to decide how to call it --
  // without this trap, `in` falls back to checking the empty target object
  // (always false), so `auth.handler` never got invoked, `auth(request)`
  // did instead, and `auth` (the Proxy, an object) isn't callable. Caught by
  // rebuilding and smoke-testing after the lazy-construction fix, not by
  // the automated suite (which never calls toNextJsHandler at all).
  has(_target, prop) {
    if (!instance) instance = buildAuth();
    return prop in instance;
  },
});
