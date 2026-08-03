# Cachet — Live Testing Plan

This is the exhaustive, scenario-by-scenario plan for testing Cachet against a real running instance with a real browser (via `agent-browser`), not just `vitest`. It is meant to be followed by an agent — see `.agents/skills/live-test-cachet/SKILL.md` for how to invoke it.

**Provenance:** every route, status code, error message, and constant below was verified by reading the actual source file or running the actual command on 2026-07-26 or 2026-07-27 — none of it is recalled from memory. The 2026-07-27 pass covered the entire multi-org subsystem (self-service org creation, email invites, member management, per-org authorization) added since the 2026-07-26 pass, plus the new certificate-verification-by-PDF-upload feature. Where a scenario was *not* actually exercised as of the relevant date (only reasoned about from the code), it is marked **[NEW — not yet run live]** rather than presented as already-verified. Do not silently upgrade a NEW item to "known-good" — run it and record what actually happened.

**Ground rule for whoever runs this: do not hallucinate results.**
- Never mark a row ✅ **PASS** without having actually executed that exact step in this session and observed the result.
- If you didn't run something (skipped, blocked, out of scope), write ⏭️ **NOT RUN** — do not infer it from this document's "expected result" column.
- If the actual output differs from expected in any way — wording, status code, count — mark it ❌ **FAIL** and quote the actual output. Do not round observed behavior up to match what was expected.
- Quote real command output / real JSON / real screenshot observations in your report, not paraphrases.

---

## 0. Known, already-fixed bugs — regression checks

Re-check all of these every time this plan runs; they're the highest-value checks in this document because they're exactly the class of bug unit tests structurally cannot catch (rendering, cross-request state, prop staleness, concurrency).

### From the 2026-07-26 pass (single-org era)

| # | Bug | Regression check |
|---|---|---|
| 1 | `/` showed Next.js's default starter page | Visit `/` unauthenticated → must end at `/login?next=%2Forgs` (route changed since orgs shipped — see §3), never show "Get started by editing app/page.tsx" |
| 2 | One unencodable name (e.g. Devanagari) crashed the *entire* generate batch, permanently blocking everyone queued after it | Upload a CSV mixing Latin and non-Latin names, generate → Latin names succeed, non-Latin names appear in the `skipped` array with a reason, nothing crashes |
| 3 | Template `<img>` was CSS-scaled by Tailwind's `max-width:100%` reset, but click-to-place math assumed natural pixel size — every placed field landed in the wrong spot on templates wider than ~734px | Upload a template ≥1000px wide, read `getBoundingClientRect()` on the `<img>` — width must be exactly `min(naturalWidth, 700)`, never anything else. Click at a known percentage, generate, and confirm the name lands at that same percentage in the output PDF |
| 4 | Email text lost whitespace around interpolated values (e.g. "expires in 15minutes") — only inside the real route-handler render path, not in an isolated script | Read the actual generated `.local/emails/*.json`/`.html` for both `MagicLinkEmail` and `CertificateDeliveredEmail` — every interpolated value must have a space on both sides where the source text has one |
| 5 | After clicking "Approve," "Generate certificates" stayed disabled until a manual page reload | Approve a dry run, then check the Generate button's disabled state *without reloading* — must be enabled immediately |

All five re-verified live on 2026-07-27 against the current codebase (routing changes noted where relevant): still fixed.

### From later the same day (2026-07-27), found during this exact live-testing pass and fixed immediately after

| # | Bug | Regression check |
|---|---|---|
| 9 | The `next` login-redirect param was set on every protected-route redirect but never read anywhere — `/api/auth/verify` computed its own destination purely from org-membership count, so a deep link (e.g. `/orgs/x/members`) always lost the user to the generic post-login default | Hit a protected deep link unauthenticated → `/login?next=%2Forgs%2Fx%2Fmembers` → request a link → the emailed URL must now contain `&next=%2Forgs%2Fx%2Fmembers` → following it must land exactly on `/orgs/x/members`, not the generic default. Also confirm the open-redirect guard: manually appending `&next=//evil.com` or `&next=https://evil.com` to a verify URL must **not** redirect off-site — falls back to the generic default instead |
| 10 | Resending an invite within the 60s cooldown was a true no-op at the DB level, but the route always returned `201 {"ok":true}` and the UI always showed "Invite sent." either way | Invite an email, then immediately invite the same email again → response body must include `"sent": false`; the UI must show "Already invited moments ago — the existing link is still valid." (amber), not "Invite sent." (green) |
| 11 | `DELETE /api/orgs/[slug]/invites/[inviteId]` always returned `200 {"ok":true}` regardless of whether `inviteId` existed, belonged to this org, or was already revoked | Revoke a nonexistent/foreign/already-revoked invite ID → `404 {"error":"Invite not found or already revoked"}`. Revoking a genuinely pending invite once still returns `200`; revoking the same id a second time now correctly 404s instead of a false `200` |

All three verified fixed live on 2026-07-27, same session that found them (see §3.6, §8.5, and §8.9 for the original scenario write-ups, now updated to reflect the fix).

### From the 2026-07-27 pass (commit `8546027`, second review pass on the org/invite subsystem)

| # | Bug | Regression check |
|---|---|---|
| 6 | Re-inviting an already-pending email was an `UPDATE`, so it never moved the row `createOrgInvite`'s daily invite cap counts by, and every call still sent an email — the cap could be bypassed entirely by resending to already-invited addresses | Invite the same email twice in quick succession (within 60s) → second call is a silent no-op: `tokenHash`, `role`, and `createdAt` on the `organization_invite` row are all unchanged, even though the route still returns `201 {"ok":true}`. Invite again *after* the 60s cooldown clears → this time the row genuinely updates (`role`/`tokenHash`/`createdAt` all change) and counts against the daily cap |
| 7 | The event-creation slug retry shared one counter between "how many existing slugs did we walk past" and "how many insert-time races did we retry," so an org's 6th event with a repeated name would hit the retry cap and 500 with no concurrency involved | Create an event with the same name **6 times** in one org, zero concurrency → all 6 succeed (`workshop`, `workshop-2`, ... `workshop-6`), none 500 |
| 8 | Both `/api/orgs` and `/api/events`'s unique-violation checks used `err instanceof DatabaseError` imported from `pg-protocol`, an undeclared transitive dependency of `pg` — fragile if the dependency tree ever resolves two copies of it | Duplicate-name org/event creation returns a clean `409` (not a `500`) — confirms `isUniqueViolation`'s duck-typed `.code === "23505"` check is doing the matching, not an `instanceof` that could silently stop working |

---

## 1. Environment setup — read before doing anything else

**Safety rules, non-negotiable:**
- **Never touch a port or process you did not start yourself.** Before starting anything, check what's already running (`lsof -i :<port>`) and ask the user which port is safe to use if unsure. If the user already has `next dev` running on this project, do not try to start a second `next dev` — Next.js 16 has a project-level lockfile that will refuse a second instance even on a different port. Use `next build && next start -p <different-port>` instead, which is not subject to that lock.
- **Never run `kill`, `pkill`, or any process-termination command without the user's explicit go-ahead in this conversation.** If you started a background server for this testing session and want it stopped afterward, ask, or just tell the user which ports you left running and let them clean up.
- **Use `bun`**, not `npm`/`pnpm`/`yarn`, for every command in this project.
- **`.env.local` is only read at process boot** by the actual Next.js server (`next dev`/`next build`/`next start`) — and for that process, real shell-set environment variables correctly take precedence over `.env.local`'s contents (verified 2026-07-27: overriding `DATABASE_URL`/`STORAGE_PROVIDER`/`MAIL_PROVIDER`/`APP_BASE_URL` on the command line before `bun run start -- -p <port>` works as expected).
- **🚨 `scripts/seed-dev.ts` and `scripts/worker.ts` do NOT behave the same way — do not assume shell env overrides apply to them.** Both scripts call `dotenv.config({ path: ".env.local", override: true })` directly, which **force-overwrites any shell-exported environment variables** with whatever is actually in `.env.local` — regardless of what you passed on the command line. If `.env.local` points at a real production database/mail provider/storage bucket (as it does in this project — real Neon Postgres, real Brevo, real R2), running either script with the intention of hitting a local test DB **will silently write to production instead**, while printing misleading log lines that make it *look* like your overrides took effect (e.g. `Open: http://localhost:3001/...` printing the `.env.local` port even though you passed a different one). **This caused a real incident during the 2026-07-27 testing pass**: two `seed-dev.ts` runs intended for a local Postgres instance instead created two events + 8 fake participants in the production Neon database, discovered only by directly querying production afterward and cleaned up manually. Do not run these two scripts against this project's real `.env.local` for testing purposes. Either:
  - Test the certificate-generation pipeline through the real UI/API against your own local Postgres instead of via `seed-dev.ts` (this is what the 2026-07-27 pass did, and it's arguably better coverage anyway — it exercises the actual self-service org creation + event creation + CSV upload flow rather than a raw DB insert), or
  - If you must run one of these two scripts locally, back up the real `.env.local`, temporarily replace it with safe local-only values, run the script, and restore the backup immediately afterward — verify the restore succeeded before doing anything else.
  - For claim-flow testing specifically, you do not need `worker.ts` at all — see §21 for a safe, local-DB-only way to synthesize a valid claim token using the app's own `generateMagicToken`/`hashToken` helpers.
- **Rebuild after every source change.** If you edit code while testing (e.g., to fix a bug you found), `next start` will keep serving the old `.next` build until you run `bun run build` again and restart.
- **Running `bun run test` with `DATABASE_URL` set truncates every table** (the integration tests' `afterEach`/`afterAll` hooks do this against whatever database `DATABASE_URL` points at). Run the automated suite *first*, before seeding any data for the live walkthrough — never in the middle of it, or your seeded fixtures disappear mid-test. This is a plain `process.env.DATABASE_URL` read with no dotenv override involved, so shell overrides work correctly here — the risk above is specific to the two scripts, not to vitest.
- **Check for port collisions on 5432 before trusting `docker compose up -d`.** If a native (non-Docker) Postgres is already listening on `127.0.0.1:5432` (e.g. a Homebrew/Postgres.app install) while `docker-compose.yml`'s container publishes to the wildcard address, connections to `localhost:5432`/`127.0.0.1:5432` will silently route to the native instance, not the container — `docker exec <container> psql` and your actual `DATABASE_URL` connections can end up talking to two completely different databases without any error. Verify with `lsof -nP -iTCP:5432 -sTCP:LISTEN` before trusting which Postgres you're actually hitting; if in doubt, query both directly and compare.

**Setup steps:**

1. Confirm a local Postgres is running and migrated:
   ```bash
   # if using docker: docker compose up -d (see the port-collision warning above)
   bun run db:migrate
   ```
2. Create a local env for the test server — **do not modify the real `.env.local`**; pass these as explicit shell env vars in front of `bun run build`/`bun run start`/`bun run test` instead:
   ```
   DATABASE_URL=postgresql://<user>@localhost:5432/<db>
   STORAGE_PROVIDER=local
   MAIL_PROVIDER=dev
   MAIL_FROM_EMAIL=certificates@cachet.local
   MAIL_FROM_NAME="Cachet Dev"
   SESSION_SECRET=<any random string>
   APP_BASE_URL=http://localhost:<PORT>   # must exactly match the port you actually run on
   ORG_NAME=Test College Tech Club        # only consumed by seed-dev.ts (see below) — the running app has no concept of a single default org anymore
   ORG_SLUG=test-college-tech-club        # same
   ORGANIZER_ALLOWLIST=organizer@example.edu  # only consumed by seed-dev.ts (see §7 note) — has ZERO effect on the running app itself as of 2026-07-27; organizer status is purely a live per-org membership lookup now
   ```
   `MAIL_PROVIDER=dev` writes emails to `.local/emails/*.json` (and `.html`) instead of sending anything real. `STORAGE_PROVIDER=local` writes to `.local/storage/` instead of R2. Never point either at a real provider for this testing.
3. Run the non-browser checks first (see §2).
4. Build and start on a port you've confirmed is free:
   ```bash
   DATABASE_URL=... STORAGE_PROVIDER=local MAIL_PROVIDER=dev ... bun run build
   DATABASE_URL=... STORAGE_PROVIDER=local MAIL_PROVIDER=dev ... bun run start -- -p <PORT>
   ```
5. Confirm `agent-browser` is installed (`agent-browser --version`); if not, see its own skill for install steps. Use a dedicated `--session` name for this run.
6. Seed data through the real UI/API (self-service org creation → invite/create-event → upload CSV, per §7 onward) rather than `scripts/seed-dev.ts`, for the reasons above. If you specifically need the seed script's fixtures (a pre-built event with a template, field, and 4 participants including a Devanagari name) and are willing to take the precautions above, it remains available — see its own header comment.

---

## 2. Non-browser sanity checks (run first, before seeding anything)

| Check | Command | Expected |
|---|---|---|
| Typecheck | `bun x tsc --noEmit -p tsconfig.json` | No output, exit 0 |
| Lint | `bun run lint` | No problems reported |
| Full test suite | `DATABASE_URL=<local pg> SESSION_SECRET=<any string> bun run test` | All tests pass, 0 failed. (Do not hardcode an expected test *count* here — it will drift as the codebase changes. The bar is zero failures and zero unexpected skips. As of 2026-07-27: 145 passed.) |
| Suite without a DB | `unset DATABASE_URL && bun run test` | The `*.integration.test.ts` files report as skipped, not failed; everything else still passes (as of 2026-07-27: 11 files / 82 tests passed, 7 files / 63 tests skipped) |
| Production build | `bun run build` | Succeeds. In the route table: `/` and `/_not-found` are `○` (static); every other route — including all of `/orgs`, `/orgs/[orgSlug]/events`, `/orgs/[orgSlug]/events/[id]`, `/orgs/[orgSlug]/members`, `/orgs/invites/[token]`, `/verify`, `/verify/[certId]`, and every `/api/*` route — is `ƒ` (dynamic). If `/orgs` or `/orgs/[orgSlug]/events` ever shows `○`, that's bug #1's exact failure mode returning — it means newly created orgs/events won't appear without a full redeploy. |

---

## 3. Root routing & unauthenticated access

`src/app/page.tsx`, `src/proxy.ts`

**Changed since the single-org era:** the root page now unconditionally redirects to `/orgs` (not `/events`) — this redirect itself is unconditional/static (no session check), so an unauthenticated visitor gets bounced twice: `/` → `/orgs` → `/login?next=%2Forgs`. `proxy.ts`'s matcher is `["/orgs/:path*", "/api/events/:path*", "/api/orgs/:path*"]` — notably `/api/auth/*` and `/api/previews/*` are NOT in this matcher (see §17 for why `/api/previews/*` still ends up authenticated anyway).

| # | Scenario | Steps | Expected result |
|---|---|---|---|
| 3.1 | Root redirect, unauthenticated | `agent-browser open http://localhost:<PORT>/` | Ends at `http://localhost:<PORT>/login?next=%2Forgs` via a two-hop redirect chain (`/` → `/orgs` → `/login?...`). Never the default Next.js template. **Verified 2026-07-27.** |
| 3.2 | `/orgs/[slug]/events` blocked, unauthenticated | `agent-browser open http://localhost:<PORT>/orgs/some-org/events` | Redirects to `/login?next=%2Forgs%2Fsome-org%2Fevents` |
| 3.3 | `/orgs/[slug]/events/[id]` blocked, unauthenticated | Open any real event id directly | Redirects to `/login?next=...` |
| 3.4 | `/api/events` blocked, unauthenticated | `curl -i http://localhost:<PORT>/api/events` | proxy.ts intercepts before the route handler runs; response is a redirect, not JSON |
| 3.5 | `/album` blocked, unauthenticated **[verify explicitly — implemented differently from 3.1–3.4]** | `agent-browser open http://localhost:<PORT>/album` with no session cookie | Redirects to `/login?next=/album`. Note: `/album` is **not** in proxy.ts's matcher — its auth check is a page-level `redirect()` inside `src/app/album/page.tsx`, a different code path from 3.1–3.4. |
| 3.6 | **[fixed 2026-07-27 — regression check #9]** The `next` query param used to be write-only (set on every redirect, never consumed) | Hit a deep, org-scoped URL unauthenticated (e.g. `/orgs/some-org/members`) → redirected to `/login?next=%2Forgs%2Fsome-org%2Fmembers` → request a magic link → follow it | You now correctly land back on `/orgs/some-org/members`. The login page (`page.tsx`/`LoginForm.tsx`) threads `next` through `/api/auth/request-link` into `requestLoginLink`, which embeds it in the emailed verify URL; `/api/auth/verify/route.ts` reads it and redirects there if `isSafeRedirectPath()` accepts it (same-origin relative path only — rejects `//host` and `scheme://host` to prevent an open redirect), otherwise falls back to the org-count-based default from §5. **Verified live 2026-07-27**, including the open-redirect guard (`next=//evil.com` correctly falls back to the safe default instead of redirecting off-site). |

---

## 4. Auth: requesting a magic link

`src/app/api/auth/request-link/route.ts`

| # | Scenario | Steps | Expected result |
|---|---|---|---|
| 4.1 | Request link, any email | POST `/api/auth/request-link` with `{"email":"anyone@example.edu"}` (or via the `/login` form) | `200 {"ok":true}`. A new file appears in `.local/emails/` with `subject: "Your Cachet sign-in link"`. **Any email works now** — there is no more allowlist gating this at all (see §5's note); the response is identical either way, to avoid leaking which emails have accounts. |
| 4.2 | Request link, empty/missing email | POST with `{}` or `{"email":""}` | `200 {"ok":true}`, no email sent, no error surfaced to caller |
| 4.3 | Email content — spacing regression (bug #4) | Read the generated email's `text` field | Must read `"...expires in 15 minutes and works once. If you didn't request it..."` with correct spacing on every word boundary, not `"15minutes"`. **Verified 2026-07-27.** |

## 5. Auth: verifying a magic link

`src/app/api/auth/verify/route.ts`

**Changed since the single-org era:** `ORGANIZER_ALLOWLIST` has **zero effect on this route** as of 2026-07-27 (confirmed via repo-wide grep — the only remaining reference anywhere in `src/` is `scripts/seed-dev.ts`). Organizer status is purely a live per-org `membership` lookup now (see §6). Post-login routing is entirely new logic, based on org/claim counts, and **ignores the `next` param** (§3.6):

**Changed again 2026-08-04:** the 2+ orgs case no longer always lands on the `/orgs` picker. `proxy.ts` sets a `cachet_last_org` cookie (90-day, `path=/`) to the org slug on every `/orgs/<slug>/...` page visit (including, it turns out, a mere prefetch of the org-switcher dropdown's `Link`s — see the note after 5.9). `resolvePostLoginDestination` reads it for the 2+ orgs case: if it names an org the user is still a member of, redirect straight to that org's `/orgs/[slug]/events`; otherwise (no cookie yet, or it names an org they've since left) fall back to the `/orgs` picker.

**Corrected 2026-08-04, later the same day:** the paragraph above is what shipped first, but it's no longer the whole story. `user.lastOrgId` (migration `0007`) is now a **durable, per-account** column, written by the `/orgs/[orgSlug]` layout on every visit, and `resolvePostLoginDestination` checks it **before** the cookie. This means "no `cachet_last_org` cookie in this browser" is no longer sufficient to predict picker-vs-skip behavior — a fresh browser/device still skips the picker if the account's `lastOrgId` was set from a visit on a *different* device. The cookie is now only a fallback, used when `lastOrgId` is unset (e.g. an account that predates this migration and hasn't revisited an org since). 5.7 below was rewritten and re-verified live 2026-08-04 to reflect this — the original wording (reproduced in git history) assumed cookie-only state.

| Session's org-membership + claim state | Lands on |
|---|---|
| Exactly 1 org membership | That org's `/orgs/[slug]/events` |
| 2+ org memberships, `user.lastOrgId` names one they're still in | That org's `/orgs/[slug]/events` — **regardless of cookie/browser**, since 2026-08-04 |
| 2+ org memberships, `lastOrgId` unset, `cachet_last_org` cookie names one they're still in | That org's `/orgs/[slug]/events` |
| 2+ org memberships, `lastOrgId` unset, no cookie or it's stale | `/orgs` (the org picker) |
| 0 org memberships, but ≥1 `claim` row | `/album` |
| 0 org memberships, 0 claims | `/orgs` — **changed 2026-08-04**: this is no longer a dismissable empty-list page, it's the non-dismissable forced org-creation gate (§7.1) |

| # | Scenario | Steps | Expected result |
|---|---|---|---|
| 5.1 | Valid token, 1-org user | Extract the raw token from the emailed URL, `agent-browser open` it | Session cookie set; redirected per the table above. **Verified 2026-07-27** for the 1-org and 0-org/0-claim cases. |
| 5.2 | Valid token, 0-org user with a claim | Same, for a user who has claimed a certificate but joined no org | Redirected to `/album`. **Verified 2026-07-27** (see §21). |
| 5.3 | Missing token | Open `/api/auth/verify` with no `?token=` | Redirects to `/login?error=missing_token` |
| 5.4 | Garbage token | Open with `?token=not-a-real-token` | Redirects to `/login?error=invalid_or_expired` |
| 5.5 | Reused token | Open the *same* valid token URL a second time | Redirects to `/login?error=invalid_or_expired` — single-use enforced |
| 5.6 | Expired token **[NEW — not yet run live]** | This needs the 15-minute TTL to actually elapse, or a direct DB edit: `UPDATE magic_token SET expires_at = now() - interval '1 minute' WHERE token_hash = '<hash of the token you generated>'` (you cannot look up by raw token — only the hash is stored). Then open the (still un-used) link. | Redirects to `/login?error=invalid_or_expired` |
| 5.7 | 2+ org user, `lastOrgId` set from a *different* browser/device, this browser has no cookie **[rewritten + verified live 2026-08-04]** | Give a user 2 orgs (so `lastOrgId` gets set to whichever was visited last), then log in as that same user from a brand-new `agent-browser` session (zero cookies) | Lands **directly on that org's `/orgs/[slug]/events`**, skipping the picker — `lastOrgId` wins even with no cookie in this browser at all. Superseded pre-2026-08-04 (later) behavior, which would have shown the picker here. |
| 5.7b | 2+ org user, `lastOrgId` unset (e.g. pre-migration account), no cookie either **[NEW]** | Null `user.lastOrgId` for a 2-org account, clear the cookie, log in | Falls back to `/orgs` (the picker) — this is the only remaining case that behaves like the original 5.7 description. Not yet run live (reasoned from code — 5.7's live run above only exercised the "no cookie but `lastOrgId` set" branch). |
| 5.8 | 2+ org user, `lastOrgId` unset, cookie names an org still a member of | Null `lastOrgId`, sign out via a direct `POST /api/auth/logout` (not the sidebar dropdown — see the note below), log back in | Lands directly on that org's events page via the cookie fallback. **Verified live 2026-08-04.** |
| 5.9 | 2+ org user, `lastOrgId` unset, cookie names an org they've since left | Set the cookie (via `document.cookie`) to an org this user is no longer a member of, null `lastOrgId`, sign out, log back in | Falls back to `/orgs` (the picker), showing their real current orgs — never errors, never redirects into the inaccessible org. **Verified live 2026-08-04.** |

**Found live 2026-08-04, not a bug in this PR's own logic:** opening the org-switcher dropdown in `OrgSidebar` silently overwrote `cachet_last_org` to an org that was only *listed* in the dropdown, never clicked — Next.js prefetches each `Link` once it renders, and `proxy.ts`'s middleware matcher (`/orgs/:path*`) fires on those prefetch requests exactly as it would a real navigation, so the cookie can end up naming an org the user only glanced at. `user.lastOrgId` is unaffected (it's written by the `/orgs/[orgSlug]` layout, a full page render, which prefetches of a dynamic route don't trigger) — this is one more reason the durable column is more accurate than the cookie. Low severity (worst case: lands you on a different org you're still a member of, or falls back to the picker — same "one extra click" ceiling the original review flagged), and it predates this PR (proxy.ts's cookie logic wasn't touched here). Testing this doc's own steps for 5.8/5.9 had to route around it by signing out via a direct `fetch('/api/auth/logout')` call instead of the dropdown's "Sign out" item, to avoid the dropdown's own prefetch clobbering the cookie mid-test.

## 6. Role-based access control — now purely per-org

`src/lib/auth/requireMembership.ts` (fully replaces the old `requireOrganizer.ts`, which no longer exists)

The old global `user.role` column and enum are **gone from the schema entirely** (migration `0003_fat_fabian_cortez.sql`: `ALTER TABLE "user" DROP COLUMN "role"; DROP TYPE "public"."user_role";`). Authorization is a live `membership` table lookup, per org, on every request — a JWT session never carries a role, so demotion/removal takes effect on the very next request, no need to wait out the 30-day session TTL.

| Role rank | `member` | `organizer` |
|---|---|---|
| Rank value | 0 | 1 |

`organizer` satisfies any `member`-required check too (`ROLE_RANK[actual] >= ROLE_RANK[required]`).

| Condition | Status | Body |
|---|---|---|
| No/invalid session (`withSession`) | 401 | `{ "error": "Session required." }` |
| Valid session, insufficient/no org membership (`assertOrgMembership` via `withSession`) | 403 | `{ "error": "You don't have access to this organization." }` |
| No/invalid session (`withOrgMembership`, used by event-scoped routes) | 401 | `{ "error": "Session required." }` |
| Valid session, event doesn't exist OR belongs to an org you're not in (`withOrgMembership`) | 404 | `{ "error": "Event not found" }` — **deliberately the same code/message for both cases**, to prevent ID-probing from revealing cross-tenant event existence |

| # | Scenario | Steps | Expected result |
|---|---|---|---|
| 6.1 | Organizer session hits their own org's events/members/API routes | — | All succeed |
| 6.2 | Plain member hits an organizer-only action (invite, create event, promote/demote/remove) | `fetch()` the action route directly | `403 { "error": "You don't have access to this organization." }`. **Verified live 2026-07-27** (a self-demoted organizer, now a plain member, tried `POST /api/orgs/[slug]/invites` → 403). |
| 6.3 | Cross-tenant: organizer of org A targets a userId/eventId that belongs only to org B | `fetch()` org A's member-management or event route with an org-B identifier | `404`, not a leak of org B's existence. **Verified live 2026-07-27**: organizer of `test-org-beta` calling `PATCH /api/orgs/test-org-beta/members/<a-user-who-is-only-a-member-of-test-org-alpha>` → `404 { "error": "This user is not a member of this organization." }`. |
| 6.4 | A session with a valid membership in org A has zero access to org B unless separately invited | — | Confirmed by the automated integration suite (`requireMembership.integration.test.ts`) — a total stranger has zero access to any org, and org-A access never leaks into org-B checks. |

---

## 7. Self-service organization creation

`src/app/api/orgs/route.ts`, `src/app/orgs/page.tsx`, `src/app/orgs/OrgPicker.tsx`, `src/app/orgs/ForcedOrgGate.tsx`, `src/app/orgs/OrgGateBackdrop.tsx`, `src/app/orgs/CreateOrgDialog.tsx` (moved up from `src/app/orgs/[orgSlug]/` on 2026-08-04, now shared by the picker and the org-scoped sidebar) — **`NewOrgForm.tsx` is deleted**, fully superseded by `CreateOrgDialog`.

This is how organizer status is actually granted now — **there are exactly three paths into having a `membership` row**, and only the first two are reachable through the running app:
1. **Self-service org creation** (this section) — creator becomes `organizer` automatically, `invitedByUserId = null`.
2. **Accepting an email invite** (§9) — invitee gets whatever role the inviting organizer chose, `invitedByUserId` set to the inviter.
3. `scripts/seed-dev.ts` directly inserting a `membership` row — a dev/demo convenience only, not reachable via the running app, and bypasses the daily cap and slug-collision logic entirely (see §1's warning about this script).

`RESERVED_ORG_SLUGS = {"invites"}` — because `/orgs/invites/...` is a literal sibling path to `/orgs/[orgSlug]/...` and would otherwise be permanently shadowed.

**Changed 2026-08-04:** `/orgs` no longer shows a dismissable empty-list state for 0-org users — it now renders a **non-dismissable, blurred-background forced gate** (`ForcedOrgGate`) that must be completed before doing anything else. Users with 1+ orgs (reachable only when there's no valid `cachet_last_org` cookie — see §5) still get a picker, now restyled with `Card`/`Button` instead of the old plain gray literals, with org creation as an ordinary dismissable dialog rather than an inline form.

| # | Scenario | Steps | Expected result |
|---|---|---|---|
| 7.1 | Forced gate for a 0-org, 0-claim user **[NEW — behavior changed 2026-08-04, not yet run live]** | Fresh user, no orgs, no claims, visit `/orgs` | The create-org dialog is open and cannot be dismissed: pressing Escape and clicking the blurred backdrop both do nothing (the dialog stays open); there is no Cancel button and no visible "X" close button. A blurred, decorative mimic of the real dashboard shell is visible behind it. The only actions available are submitting the form or "Sign out." |
| 7.1b | Claim-holder who navigates to `/orgs` directly **[NEW, not yet run live]** | A user with 0 orgs but ≥1 claimed certificate manually visits `/orgs` (not via login redirect, which would send them to `/album` instead — see §5) | Still shows the forced gate (they may genuinely want to create an org), but with an additional always-visible "Back to your album" link, distinct from Sign out. |
| 7.1c | Rate-cap dead-end escape valve **[NEW, not yet run live]** | A 0-org user who has already hit the 5-orgs/24h creation cap (§7.7) reaches the forced gate | The 429 error message and the "Sign out" action are both visible at the same time — signing out must remain usable even while the rate-cap error is showing, since it's the only way out of this state until the cap resets. |
| 7.2 | Create org, happy path | Submit a unique name via the dialog (forced gate or the picker's "Create organization" button) | `201`, redirects to `/orgs/<slug>/events` (a fresh org has no events yet). **Re-verify against the new dialog** — was previously verified 2026-07-27 against the old inline form. |
| 7.3 | Create with empty name | `POST /api/orgs {"name":""}` | `400 { "error": "Organization name is required" }`. Unaffected by the UI change — **still holds, API unchanged.** |
| 7.4 | Create with a taken name | Create the same name twice | Second call: `409 { "error": "That name is already taken (or too similar to one that is) — try another." }`. **No auto-suffixing for orgs** (unlike events, §13) — a taken name is rejected outright, by design. **Still holds, API unchanged.** |
| 7.5 | Create with a name that slugifies to a taken slug | e.g. create "Test Org Alpha", then "test org alpha!!!" | Same `409` as 7.4 — slug collision, not just exact-name collision. **Still holds, API unchanged.** |
| 7.6 | Create with the reserved slug "invites" | `POST /api/orgs {"name":"Invites"}` | Same `409` as 7.4 — indistinguishable from a genuine collision, by design. **Still holds, API unchanged.** |
| 7.7 | Daily creation cap | Create 5 orgs in a day, then try a 6th | 6th call: `429 { "error": "You've created 5 organizations in the last 24 hours — try again tomorrow." }`. **Still holds, API unchanged** — but see 7.1c for the new UI implication when this fires from the forced gate. |
| 7.8 | Org list shows role per org (2+ orgs, no valid last-active cookie) | View `/orgs` as a user in several orgs with different roles, with no `cachet_last_org` cookie for any of them | Each row shows "Organizer" or "Member" correctly, ordered by org name, in the restyled `Card`-based picker. **Re-verify against the new picker** — previously verified 2026-07-27 against the old plain list. |
| 7.9 | Two concurrent creates of the identical name | — | Exactly one org survives; the loser's `Promise.allSettled` result rejects; the survivor has exactly one membership row. Confirmed by the automated integration suite, unaffected by the UI change. |

---

## 8. Member invites

`src/lib/orgs/inviteService.ts`, `src/app/api/orgs/[orgSlug]/invites/route.ts`, `src/app/orgs/[orgSlug]/members/page.tsx` + `InviteMemberForm.tsx`/`PendingInviteRow.tsx`

Constants: invite token TTL = 7 days. Resend cooldown = 1 minute. Daily invite cap = 20 per org (counted by `organization_invite` rows with `createdAt` in the last 24h).

| # | Scenario | Steps | Expected result |
|---|---|---|---|
| 8.1 | Invite, happy path | Organizer submits the invite form with a new email + role | UI shows "Invite sent.", a `Pending invites` row appears (`router.refresh()`-driven, no manual reload needed — the modern equivalent of bug #5's fix class). Email written to `.local/emails/` with subject `` "You're invited to join <org> on Cachet" `` and body containing `` /orgs/invites/<token> ``, "This link expires in 7 days." **Verified 2026-07-27.** |
| 8.2 | Invalid email | `POST .../invites {"email":"not-an-email","role":"member"}` | `400 { "error": "A valid email is required" }`. **Verified 2026-07-27.** |
| 8.3 | Invalid role | `POST .../invites {"email":"x@y.edu","role":"admin"}` | `400 { "error": "role must be \"member\" or \"organizer\"" }`. **Verified 2026-07-27.** |
| 8.4 | Invite someone who's already a member | Invite an email with an existing membership in this org | `409 { "error": "<email> is already a member of this organization." }`. **Verified 2026-07-27.** |
| 8.5 | Resend within the cooldown — **[fixed 2026-07-27 — regression check #10]** | Invite the same (still-pending) email again within 60 seconds | The DB row is still completely untouched (same `role`, `tokenHash`, `createdAt` as before — that part was always correct). The route now returns `201 {"ok":true,"sent":false}` (was: indistinguishable from a real send), and the UI shows an amber "Already invited moments ago — the existing link is still valid." instead of a false-positive green "Invite sent." **Verified live 2026-07-27**, both at the API level (`sent:false`) and by driving the real form twice in a row. |
| 8.6 | Resend past the cooldown | Invite the same pending email again after 60+ seconds, with a different role | Row genuinely updates: new `tokenHash` (old link now dead), new `role`, `createdAt` bumped — which is what makes it count against the daily cap. **Verified 2026-07-27**: role changed member→organizer, tokenHash changed, createdAt bumped by the actual elapsed wall-clock time. |
| 8.7 | Daily invite cap | Send 20 invites to distinct emails in one org in a day, then a 21st | 21st: `429 { "error": "This organization has sent 20 invites in the last 24 hours — try again tomorrow." }`. **Verified 2026-07-27**: invites 1–20 all `201`, 21st hit the cap with this exact message. |
| 8.8 | Revoke, happy path | Organizer clicks "Revoke" on a pending invite | `200 {"ok":true}`, `revoked_at` set, row disappears from the pending list on refresh |
| 8.9 | Revoke a nonexistent/foreign/already-revoked invite ID — **[fixed 2026-07-27 — regression check #11]** | `DELETE /api/orgs/[slug]/invites/DOES-NOT-EXIST` | Now `404 {"error":"Invite not found or already revoked"}` — the route scopes its `UPDATE` to `isNull(revokedAt)` and checks `.returning()` for an affected row. Revoking a genuinely pending invite still returns `200 {"ok":true}`; revoking that same id again now correctly 404s instead of a false `200`. **Verified live 2026-07-27**: nonexistent id → 404, real invite → 200 once, same id again → 404. |
| 8.10 | Non-organizer tries to invite | Plain member calls `POST .../invites` | `403` (see §6.2) |

---

## 9. Accepting or declining an invite

`src/lib/auth/organizationCustomLogic.ts`'s `acceptOrgInvite`/`declineOrgInvite`/`previewOrgInvite`/`classifyInviteStatus` (the file was previously misnamed in this doc as `src/lib/orgs/inviteService.ts` — that file never existed; corrected 2026-08-04), `src/app/orgs/invites/[token]/page.tsx` + `ConfirmDeclineCard.tsx`/`InviteMismatchCard.tsx` (replaces the deleted `AcceptInviteButton.tsx`), `src/app/api/orgs/invites/[token]/accept/route.ts` + new `.../decline/route.ts`

**Rewritten 2026-08-04.** The single biggest change: every non-pending state now gets its own accurate, distinct message — "expired," "already accepted," "declined," "revoked," "canceled" (a real, previously-undistinguished status set by Better Auth's own resend mechanic, §8.6), and a generic "unavailable" fallback for anything else, instead of the old shared "Invalid invite" message for all of them. There is also no more one-click anonymous accept: **a session is now required before the page shows any action at all**, for both brand-new and already-logged-in visitors, and the single "Accept invite" button is replaced by an explicit Accept/Decline choice.

| # | Scenario | Steps | Expected result |
|---|---|---|---|
| 9.1 | Accept, brand-new invitee (no prior session) | Open a real, still-pending invite link with no cookies | Redirects to `/login?next=%2Forgs%2Finvites%2F<token>`. Logging in (magic link or Google, using the invited email) lands back on the same invite page, now showing "You're invited / Join `<org>` as a `<role>`." with **Accept** and **Decline** buttons. Clicking Accept → session cookie set (already existed from login), redirected to `/orgs/<slug>/events`, `membership` row created with the invited role. **[NEW — behavior changed 2026-08-04, not yet run live]**, supersedes the old one-click flow verified 2026-07-27. |
| 9.1b | Accept, already-logged-in matching-email user **[NEW, not yet run live]** | While already signed in as the invited email, open the invite link | No login round-trip needed — straight to the Accept/Decline card, same as 9.1 from that point on. This is the behavior change from "instant one-click accept" to "always requires an explicit click," even when no new authentication is needed. |
| 9.2 | Decline, happy path **[NEW, not yet run live]** | On the Accept/Decline card, click Decline | Invitation flips to `status: "declined"` (confirmed no migration was needed — `status` is free-text). Redirects to wherever `resolvePostLoginDestination` would otherwise send this user (their most-recently-active org if they have one and its cookie is valid, the `/orgs` picker if they have 2+ with no valid cookie, or **the new forced org-creation gate (§7.1)** if they have none at all) — this is the exact "check whether they have any org, or give them a create-org gate" behavior requested, implemented as a direct reuse of that function, not a re-derivation. |
| 9.3 | Re-visit an already-accepted invite | Open the same link again after 9.1 | "This invite has already been accepted." — no more generic "Invalid invite." |
| 9.4 | Re-visit an already-declined invite **[NEW, not yet run live]** | Open the same link again after 9.2 | "You already declined this invite." — distinct message, and this is now permanent (unlike a mere "not now" — see the decision recorded when this feature was built). |
| 9.5 | Revoked invite | Revoke via §8.8, then open the invite link | "This invite was revoked by the organization." — distinct message, no session check needed to see it. |
| 9.6 | Expired invite | `UPDATE invitation SET expires_at = now() - interval '1 hour' WHERE id = '<id>'`, then open the link | "This invite has expired. Ask the organizer to send a new one." |
| 9.7 | Superseded-by-resend ("canceled") invite **[NEW — this status was never distinguished before 2026-08-04, not yet run live]** | Get invited, then have the organizer resend past the 60s cooldown (§8.6) — this cancels the old row — then open the **old** (pre-resend) link | "This invite was replaced by a newer one — check your email for the most recent invite link." — previously indistinguishable from every other dead-link case. |
| 9.8 | Garbage/malformed token | Open `/orgs/invites/this-is-not-a-real-token` | "This invite link doesn't exist." — distinct from every "existed but is no longer actionable" case above; confirms hashing garbage input doesn't crash the lookup. |
| 9.9 | Email mismatch — logged in as someone else | While logged in as user X, open an invite addressed to a different email Y | Page shows a "Wrong account" card with both emails and a "Log out and switch accounts" button — **[NEW]** this is now an actual action (not just text), and carries `next` back to this same invite URL so logging back in as the right person lands here again automatically. |
| 9.10 | Email mismatch — API defense in depth (accept) | While logged in as X, `POST /api/orgs/invites/<Y's token>/accept` directly | `409 { "error": "This invite is for <Y>, but you're signed in as a different account.", "invitedEmail": "<Y>" }`. Unchanged from before. |
| 9.10b | Email mismatch — API defense in depth (decline) **[NEW, not yet run live]** | Same, but `POST .../decline` | Same `409` shape as 9.10 — decline re-checks the mismatch independently, same as accept. |
| 9.11 | No session at all — API defense in depth **[NEW, not yet run live]** | `POST /api/orgs/invites/<token>/accept` (or `/decline`) with no session cookie at all | `401 { "error": "Session required." }` — this is the actual mechanism that closes off the old anonymous-accept path for a determined direct-API caller, now that the page itself always requires a session before rendering any action. |
| 9.12 | Concurrent double-accept of the same still-valid token | Fire two simultaneous `POST .../accept` requests for the same unaccepted token | **Corrected expectation, 2026-08-04**: exactly one resolves `200 accepted`, the other resolves `410` with "This invite has already been accepted." (previously documented as "both resolve 200" — that was true of the old unconditional-write version, but the new atomic-claim rework, added specifically to fix 9.13, makes the loser observe the accurate outcome instead). Exactly one membership row survives either way. |
| 9.13 | **[NEW — the race this whole rework exists to fix, not yet run live]** Concurrent accept vs. decline of the same still-pending token | Fire simultaneous `POST .../accept` and `POST .../decline` for the same token | Exactly one wins: either the invite is `accepted` with a membership row and the decline call observes `410 already_accepted`, or the invite is `declined` with no membership row and the accept call observes `410` with "You already declined this invite." **Never** both a membership row and a `declined` status coexisting — this was a real, fixed-before-shipping bug in the first draft of `acceptOrgInvite`'s status write (see the automated integration test of the same name for the mechanism). |
| 9.14 | Inviting an existing org member to a *different* role, and having them "accept" a stale second invite | Unchanged from before — `createOrgInvite`'s own `AlreadyMemberError` check still blocks a second invite to an already-current member at *creation* time (§8.4), before any stale pending row could exist to test this against. Still ⏭️ NOT RUN, not definitively ruled out. |

---

## 10. Member management: promote, demote, remove

`src/lib/orgs/membershipService.ts`, `src/app/api/orgs/[orgSlug]/members/[userId]/route.ts`, `src/app/orgs/[orgSlug]/members/MemberRow.tsx`

Both `updateMemberRole` and `removeMember` run inside a `db.transaction` that `SELECT ... FOR UPDATE`-locks every organizer row in the org before checking the guard below — this is what makes concurrent demotes/removes of different organizers serialize safely instead of racing past the check.

**Guard:** demoting or removing the org's last remaining organizer is blocked — `409 { "error": "This is the only organizer left in this organization — promote someone else first." }`. Promoting is never blocked by this guard (only checked when the *target* role/action would leave zero organizers).

| # | Scenario | Steps | Expected result |
|---|---|---|---|
| 10.1 | Promote a member to organizer | Organizer `PATCH`es another member's role to `organizer` | `200 {"ok":true}`. **Verified 2026-07-27.** |
| 10.2 | Self-demote when another organizer remains | Organizer demotes themself while a co-organizer exists | `200 {"ok":true}` — succeeds. `isSelf` does **not** disable the row's action buttons in `MemberRow.tsx`; self-demote/self-remove is fully reachable through the UI, not just the API. **Verified 2026-07-27.** |
| 10.3 | Self-demote as the *last* organizer | Sole remaining organizer tries to demote themself | `409` with the exact guard message above. **Verified 2026-07-27.** |
| 10.4 | Self-remove as the *last* organizer | Sole remaining organizer tries to remove themself | Same `409` guard. **Verified 2026-07-27.** |
| 10.5 | Remove a plain member (safe case) | Organizer removes a non-organizer member | `200 {"ok":true}`, membership row deleted | 
| 10.6 | Target a userId who was never a member of this org | `PATCH`/`DELETE` with a nonexistent or foreign userId | `404 { "error": "This user is not a member of this organization." }`. **Verified 2026-07-27** for both a fake ULID and a real user who belongs only to a different org — same response either way, no existence leak. |
| 10.7 | Invalid role in promote/demote body | `PATCH { "role": "admin" }` | `400 { "error": "role must be \"member\" or \"organizer\"" }` |
| 10.8 | Removing a member doesn't disturb events they created | Remove a member who authored an event, check that event afterward | `event.createdByUserId` still points at the (now former) member's still-existing `user` row — confirmed by the automated integration suite, not re-run live this pass. |
| 10.9 | Two organizers demote each other concurrently | — | The `SELECT...FOR UPDATE` lock serializes them; exactly one of the two concurrent requests rejects with `LastOrganizerError`, the remaining-organizer count never hits zero. Confirmed by the automated integration suite (this was itself a caught-by-review bug before the lock was added — a prior check-then-update pattern raced). Not re-run live this pass; low priority to repeat manually since it's a pure DB-transaction property, well-covered by the integration test. |

---

## 11. Events: list & create

`src/app/api/events/route.ts`, `src/app/orgs/[orgSlug]/events/page.tsx`

**Changed since the single-org era:** `GET` was removed entirely from this route (no callers — the events list page queries the DB directly as a server component). Event slugs are **no longer globally unique**, only unique per-org (`event_org_slug_unique_idx` on `(organizationId, slug)`); the old global `event_slug_unique` constraint is gone. Event slugs are never used for routing (that's always the ULID `event.id`) — they exist for a possible future slug-keyed public page.

| # | Scenario | Steps | Expected result |
|---|---|---|---|
| 11.1 | Empty list | Fresh org, no events yet | Page shows "No events yet." **Verified 2026-07-27.** |
| 11.2 | Create event, happy path | `POST /api/events {"name": "...", "orgSlug": "..."}` as an org organizer | `201`, event created, workspace UI reachable at `/orgs/<slug>/events/<id>`. **Verified 2026-07-27.** |
| 11.3 | Create with empty name | Omit or blank `name` | `400 { "error": "name is required" }`. **Verified 2026-07-27.** |
| 11.4 | Create with missing `orgSlug` | Omit `orgSlug` | `400 { "error": "orgSlug is required" }`. **Verified 2026-07-27.** |
| 11.5 | Create against a nonexistent org | `orgSlug` doesn't match any org | `404 { "error": "Organization not found" }`. **Verified 2026-07-27.** |
| 11.6 | Non-organizer tries to create an event | Plain member of the org calls this route | `403` (see §6.2) |
| 11.7 | Slug collision handling (auto-suffix, unbounded) — **regression check #7** | Create an event with the exact same name **6 times** in one org, zero concurrency | All 6 succeed: `workshop`, `workshop-2`, `workshop-3`, `workshop-4`, `workshop-5`, `workshop-6`. None 500. **Verified 2026-07-27** — this is the exact case commit `8546027` fixed (previously the shared-counter bug meant the 6th create would incorrectly hit the insert-retry cap and 500 with zero concurrency involved). |
| 11.8 | Two concurrent creates of the identical `(org, slug)` pair | — | Exactly one row survives, one `Promise.allSettled` result rejects. Confirmed by the automated integration suite ("event slug uniqueness under concurrency"). |
| 11.9 | List reflects state correctly | After template upload + dry-run approval on one event | That event's list row shows "Template configured" and "· Dry run approved"; an event without those shows neither |

---

## 12. Event detail page & template upload

`src/app/api/events/[id]/route.ts`, `.../template/route.ts`, `.../template-image/route.ts`, `src/lib/pdf/imageConversion.ts`, `src/app/orgs/[orgSlug]/events/[id]/page.tsx`

Routing moved to `/orgs/[orgSlug]/events/[id]` (server component resolves the org by slug, checks `hasOrgMembership(..., "member")`, and calls Next's `notFound()` — a real 404 — if either the org or the membership check fails, same indistinguishable-404 pattern as elsewhere).

Template upload does not gate on MIME type. Any format `sharp` can decode is converted server-side to PNG before storage. **PNG, JPEG, WebP, GIF (first frame only), AVIF, TIFF, SVG** all work; genuine HEIC/HEIF (the iPhone camera default) does not — the route detects it by its ISO-BMFF `ftyp` major brand and returns a specific, honest error.

| # | Scenario | Steps | Expected result |
|---|---|---|---|
| 12.1 | Valid event id | Open `/orgs/<slug>/events/<real id>` | 200, workspace UI renders all 5 sections. **Verified 2026-07-27.** |
| 12.2 | Nonexistent event id | Open `/orgs/<slug>/events/DOES-NOT-EXIST` | 404 page ("This page could not be found") |
| 12.3 | `GET /api/events/[id]` valid / invalid | curl both | `200 {event: {...}}` / `404 {"error":"Event not found"}` |
| 12.4 | Upload PNG | Upload a PNG ≥1000px wide via the file input | `200`; `widthPx`/`heightPx` match the file's actual dimensions. **Verified 2026-07-27** (1200×800 PNG). |
| 12.5 | Upload JPEG / WebP / GIF / AVIF / TIFF / SVG | Upload each format | `200`, stored template is always converted to PNG regardless of source format. Not re-verified live this pass (verified 2026-07-26, and covered by the automated conversion pipeline test); low risk of regression since `imageConversion.ts` wasn't touched by the org-subsystem commits. |
| 12.6 | Upload SVG with only a `viewBox`, or smaller than 1200px wide | Upload it | Rasterized at **at least 1200px wide** via density-based upscale, not the tiny stated size |
| 12.7 | Upload a genuine HEIC/HEIF photo | Upload it | `400`, error specifically mentions HEIC/HEIF and iPhone, telling the organizer to export as PNG/JPEG first |
| 12.8 | Upload a non-image file | Upload a `.txt` or corrupt binary | `400`, error starts with `"Couldn't read this as an image:"` |
| 12.9 | Upload with no file | POST with no `image` field | `400 {"error":"Missing image file"}` |
| 12.10 | `GET .../template-image`, exists / missing | curl both | `200 image/png` / `404 {"error":"No template uploaded"}` |
| 12.11 | **Regression: display size (bug #3)** | After uploading a template ≥1000px wide, run in the browser console: `document.querySelector('img[alt="Certificate template"]').getBoundingClientRect()` | `width` is exactly `min(naturalWidthPx, 700)`. **Verified 2026-07-27**: a 1200×800 upload rendered at exactly 700×466.65625. |
| 12.12 | Vercel bundling check | Deploy to Vercel and upload a template on the live deployment | Not re-verified this pass — see `HANDOVER.md`'s known-gaps section; `sharp` is a native-binary dependency worth confirming on first real deploy. |

---

## 13. Field placement

`src/app/api/events/[id]/fields/route.ts`

| # | Scenario | Steps | Expected result |
|---|---|---|---|
| 13.1 | Click-to-place, then save | Dispatch a `MouseEvent('click', {clientX, clientY})` on the template `<img>` at a known offset, click "Save field position" | Marker overlay appears exactly at the click position (confirmed via screenshot — a "name" pill rendered at the clicked coordinates); `POST /api/events/[id]/fields` returns `200`. **Verified 2026-07-27**, click at 10%,10% of the displayed image. |
| 13.2 | Save fields before template dimensions exist | `fetch` the fields endpoint directly on an event with no template | `400 {"error":"Upload a template image before placing fields"}` |
| 13.3 | Unsupported font | POST with `"font":"ComicSans"` | `400 {"error":"Unsupported font: ComicSans"}` |
| 13.4 | Position round-trips across reload | Save a field, reload, screenshot the marker position | Marker reappears at the same visual position |
| 13.5 | End-to-end position correctness | Click at a known %, save, generate, download and read the PDF | The name text visually appears at that same % on the page |

---

## 14. Participants CSV

`src/app/api/events/[id]/participants/route.ts`, `src/lib/csv/validate.ts`

The shipped fixture `fixtures/adversarial.csv` has exactly 50 data rows. On a **freshly created event with zero existing participants**, uploading it must produce exactly:

| Row # | Content | Issue code | Included in `participants`? |
|---|---|---|---|
| 3 | Carol Diaz / carol.diaz@example.edu | — (first occurrence) | Yes |
| 4 | Carol D / CAROL.DIAZ@example.edu | `DUPLICATE_EMAIL` (dup of row 3) | **No** |
| 5 | Dave Patel / dave[at]example.edu | `INVALID_EMAIL` | **No** |
| 6 | `Smith, John "JJ"` / john.smith@example.edu | — (quoted field, comma + escaped quotes) | Yes |
| 7 | अनन्या शर्मा | `NON_LATIN_NAME` (Devanagari) | **Yes** — warned, not excluded |
| 8 | فاطمة الزهراء | `NON_LATIN_NAME` (Arabic) | **Yes** — warned, not excluded |
| 9 | 60×"X" | `NAME_TOO_LONG` | **Yes** — warned, not excluded |
| 10 | (blank,blank) | `EMPTY_ROW` | **No** |
| 11 | "No Email Here", (blank) | `MISSING_EMAIL` | **No** |
| 12 | (blank), noname@example.edu | `MISSING_NAME` | **No** |
| 13 | "   ","   " (whitespace only) | `EMPTY_ROW` | **No** |

That's 6 excluded rows out of 50 → **`excludedCount: 6, inserted: 44, updated: 0, totalParticipants: 44`** on a fresh event.

| # | Scenario | Steps | Expected result |
|---|---|---|---|
| 14.1 | Upload the adversarial fixture, fresh event | Upload `fixtures/adversarial.csv` | Exactly matches the table above — UI reads "44 participant(s) total (44 added, 0 updated from this upload, 6 row(s) excluded)" with every warning message listed. **Verified 2026-07-27**, byte-for-byte match on the summary line and every warning message. |
| 14.2 | Re-upload the same fixture | Upload it again on the same event | `inserted: 0`, `updated: 44` |
| 14.3 | Re-upload after a real send | Generate + send for at least one participant, re-upload with a changed name for that participant | Name updates; existing `certificate`/`delivery` row untouched |
| 14.4 | Empty CSV file | Upload a zero-byte file | `400 {"ok":false,"fatalError":"The CSV file is empty."}` |
| 14.5 | Unrecognized headers | Upload a CSV with no `Name`/`Email`-like headers | `400 {"ok":false,"fatalError":"Could not find an email column automatically...","detectedHeaders":{"name":null,"email":null}}` |
| 14.6 | Missing file field | POST with no `csv` field | `400 {"error":"Missing csv file"}` |
| 14.7 | `GET /api/events/[id]/participants` | curl it | `200 {participants: [...]}` sorted by name |

---

## 15. Dry run

`src/lib/certificates/dryRun.ts`, `src/app/api/events/[id]/dry-run/route.ts`

**Changed since the single-org era:** `GET /api/previews/[eventId]/[previewId]` now requires org membership (`withOrgMembership(eventId, "member", ...)`) — **this is a security fix**, not just a routing update. The old plan assumed unauthenticated curl access to preview PDFs; that's no longer true.

| # | Scenario | Steps | Expected result |
|---|---|---|---|
| 15.1 | Dry run with real participants | Run on an event with ≥3 participants | Uses the first 3 by id; generates 3 preview PDFs; UI shows the 3 names as links + an "Approve" button. **Verified 2026-07-27** (Alice Fernandes, Carol Diaz, Bob Rao). |
| 15.2 | Dry run with zero participants | Run dry run before uploading any CSV | Falls back to synthetic names: `"Sample Participant One"`, `"Sample Participant Two"`, `"Sample Participant Three"` |
| 15.3 | Dry run without a template | `fetch` on an event with no template | `400`, error matches `/template is not fully configured/i` |
| 15.4 | Preview PDF content | Download a preview PDF and read it | Footer reads `Certificate ID: PREVIEW-<ulid> · Verify at <APP_BASE_URL>/verify/PREVIEW-<ulid>` |
| 15.5 | **[changed 2026-07-27]** `GET /api/previews/[eventId]/[previewId]`, no session | curl it with no cookies | `401 { "error": "Session required." }` — **not** a 404, and **not** accessible unauthenticated at all anymore. **Verified 2026-07-27.** |
| 15.6 | Same, valid session but wrong org | A user with no membership in this preview's org | `404` (via `withOrgMembership`'s indistinguishable-404 pattern, see §6) |
| 15.7 | Same, valid membership, nonexistent previewId | curl a made-up id while properly authenticated | `404 {"error":"Preview not found or expired"}` |
| 15.8 | Approve | Click "Approve" | `200`; `dry_run_approved_at` set; **"Generate certificates" button enables without a page reload** (bug #5 regression). **Verified 2026-07-27**: `disabled` read `false` immediately post-click, no reload. |
| 15.9 | Approve nonexistent event | `fetch` approve-dry-run on a bogus id | `404 {"error":"Event not found"}` |

---

## 16. Generate

`src/lib/certificates/generate.ts`, `src/app/api/events/[id]/generate/route.ts`

| # | Scenario | Steps | Expected result |
|---|---|---|---|
| 16.1 | Generate before approval | `fetch` generate on an unapproved event | `400`, matches `/dry run has not been approved/i` |
| 16.2 | Generate happy path | Approve + generate on a fully configured event | `{generated, remaining, overflowWarnings: [], skipped: []}`; certificate + delivery (`QUEUED`) rows 1:1 with participants |
| 16.3 | Idempotency | Re-run generate immediately (`remaining: 0`) | `{generated: 0, remaining: 0}` |
| 16.4 | Chunking boundary (>20 participants) | Generate on an event with 44 valid participants (adversarial fixture) | Client loops in batches of 20 until `remaining` hits 0; the whole run reports a single final "Done — N certificates generated" once complete. **Verified 2026-07-27**: 44-participant event, observed mid-run progress text "Generating… (18 so far)" then final "Done — 42 certificates generated and queued." (42 = 44 − 2 unencodable names, see 16.5). |
| 16.5 | Skip unencodable names — **regression check #2** | Generate on an event with non-Latin names (Devanagari + Arabic in the adversarial fixture) | Latin-named participants get certificates; both non-Latin names appear in `skipped` with `reason` matching `/character set isn't supported/i`; no exception propagates, no other participant affected. **Verified 2026-07-27** — both अनन्या शर्मा and فاطمة الزهراء correctly skipped with distinct messages, 42 others succeeded. |
| 16.6 | Skipped participant never blocks progress on re-run | Re-run generate after 16.5 | `generated: 0`, but `skipped` reported again, not silently dropped |
| 16.7 | UI stops looping on zero progress | Watch the client-side loop when a skipped-only batch is hit | Loop stops as soon as a call returns `generated: 0`, regardless of `remaining` |
| 16.8 | Overflow / auto-shrink | Place a field with a narrow `maxWidthPt`, generate a long name | `overflowWarnings` includes an entry with `usedSizePt < requestedSizePt`; `stillOverflowing: true` if even the 8pt floor doesn't fit |

---

## 17. Delivery dashboard

`src/app/api/events/[id]/deliveries/route.ts`

| # | Scenario | Expected result |
|---|---|---|
| 17.1 | Fetch counts | `200 {counts: {QUEUED, SENDING, SENT, FAILED, BOUNCED, REVIEW}}` — all six keys always present, even at 0. **Verified 2026-07-27**: `{"QUEUED":42,"SENDING":0,"SENT":0,"FAILED":0,"BOUNCED":0,"REVIEW":0}` immediately after a 42-certificate generate. |
| 17.2 | Counts match reality after generate | `QUEUED` equals the number just generated |
| 17.3 | Counts match reality after send | `QUEUED` decreases, `SENT` increases by the same amount |

---

## 18. Worker / sending

`scripts/worker.ts`, `src/lib/queue/worker.ts`

**🚨 See §1's warning before running this script.** `scripts/worker.ts` uses the same `dotenv.config({ override: true })` pattern as `seed-dev.ts` — it will connect to whatever is in the real `.env.local`, not your shell overrides, unless you take the precautions described there. This was **not run live** during the 2026-07-27 pass for exactly this reason (having just discovered the pattern via `seed-dev.ts` causing a production write). The queue/worker logic itself is covered by the automated integration suite (`postgresRepository.integration.test.ts` and related), which passed cleanly against the local test DB.

| # | Scenario | Steps | Expected result |
|---|---|---|---|
| 18.1 | Send happy path | `bun run send` with `QUEUED` rows present (after taking §1's precautions) | `{sent: N, failed: 0, ..., stopReason: "batch_empty"}`; each recipient gets a correctly personalized email in `.local/emails/` |
| 18.2 | Nothing to send | `bun run send` with zero `QUEUED` rows | `{sent: 0, stopReason: "batch_empty"}` |
| 18.3 | Idempotency | Run `bun run send` twice in a row | Second run sends 0 |
| 18.4 | Event-scoped send | `bun run send --event <event-A-id>` with two events both having `QUEUED` deliveries | Only event A's rows claimed and sent |
| 18.5 | Per-email claim token uniqueness | Compare `token=` across two different recipients | Every recipient gets a distinct token |
| 18.6 | Certificate download URL correctness | Compare `certificateDownloadUrl` in each email against that recipient's actual `certificate.id` | Must match — a mismatch here is the row-misalignment bug class the whole plan exists to catch |

---

## 19. Claim flow

`src/lib/claims/service.ts`, `src/app/api/claim/verify/route.ts`

**You do not need `worker.ts` to test this.** A claim token is just a `magic_token` row with `purpose = 'claim'` — you can synthesize one directly against your local test DB using the app's own hashing helpers, entirely safely (no risk of the `.env.local` override issue, since this is a one-off script with an explicit `DATABASE_URL` and no `dotenv` import):

```bash
DATABASE_URL="postgresql://<local>" bun -e '
import { getDb } from "./src/db";
import { magicToken } from "./src/db/schema";
import { generateMagicToken } from "./src/lib/auth/magicToken";
import { ulid } from "ulid";

const db = getDb();
const { raw, hash } = generateMagicToken();
await db.insert(magicToken).values({
  id: ulid(),
  tokenHash: hash,
  email: "<a real participant email in your local DB>",
  purpose: "claim",
  expiresAt: new Date(Date.now() + 60 * 24 * 7 * 60 * 1000),
});
console.log("RAW_TOKEN=" + raw);
'
```
Then open `http://localhost:<PORT>/api/claim/verify?token=<RAW_TOKEN>` directly. **Verified working 2026-07-27** as a substitute for the real send-triggered claim link.

| # | Scenario | Steps | Expected result |
|---|---|---|---|
| 19.1 | Claim happy path | Open a real (or synthesized, per above) claim link | Session cookie set; redirected to `/album`; a `claim` row created linking that participant to a (possibly new) `user`. **Verified 2026-07-27** via the synthesized-token method. |
| 19.2 | Reused claim token | Open the same claim link again | Redirects to `/login?error=invalid_or_expired`. **Verified 2026-07-27.** |
| 19.3 | Missing / garbage token | Open with no token, or a made-up one | `/login?error=missing_token` / `/login?error=invalid_or_expired` |
| 19.4 | Cross-event claim | Give the same email participant rows in two different events, generate+send both, claim via either token | Both events' certificates appear in `/album` after a single claim — `verifyClaimToken` links every participant row matching that email across all events. Not re-run live this pass (requires the send worker to set up naturally, or careful manual delivery-row seeding); still a real, documented design choice per `src/lib/claims/service.ts`'s docstring. |
| 19.5 | Already-claimed participant, second claim attempt | Claim once, then trigger a second claim token for the same participant row | No duplicate `claim` row (unique constraint on `participant_id`) |

---

## 20. Album

`src/app/album/page.tsx`

| # | Scenario | Expected result |
|---|---|---|
| 20.1 | Album with ≥1 claim | Lists each claimed certificate with event name, org name, and a working Download link. **Verified 2026-07-27**: "Workshop / Test Org Beta / Download". |
| 20.2 | Album with 0 claims | "No certificates claimed yet." **Verified 2026-07-27.** |
| 20.3 | **Known, honest gap:** stamp labels | Nothing in the current UI ever creates a `stamp` row — the Album query left-joins `stamp` for a label, but that join will always be null. Don't report this as a bug; it's an unbuilt feature (stamps/collections explicitly out of v1). Do flag it if the UI *crashes* rather than just omitting the label. |

---

## 21. Public verify page (by certificate ID)

`src/app/verify/[certId]/page.tsx`

| # | Scenario | Steps | Expected result |
|---|---|---|---|
| 21.1 | Valid certificate | Open `/verify/<real certId>` | Green "Valid certificate" card with correct name, event, org, issue date, certificate ID. **Verified 2026-07-27.** |
| 21.2 | Nonexistent certificate | Open `/verify/DOES-NOT-EXIST` | Red "Not found" card, HTTP status is a plain `200` (no `notFound()` call — this is a conditional render, not a 404). **Verified 2026-07-27**: curl confirmed `200`. |
| 21.3 | Revoked certificate | `UPDATE certificate SET revoked_at = now() WHERE id = '<real certId>'`, open its verify page | Amber "Revoked" card, stating the PDF may still exist elsewhere but is no longer valid. **Verified 2026-07-27.** |
| 21.4 | Both verify surfaces cross-link | Look at the page footer | `/verify` links to `/verify/<id>` and vice versa ("Have a certificate PDF instead of an ID? Upload it here."). **Verified 2026-07-27.** |

---

## 22. Certificate verification by PDF upload — **new feature, not in the 2026-07-26 pass**

`src/app/verify/page.tsx` + `VerifyUploadForm.tsx`, `src/app/api/verify/upload/route.ts`, `src/lib/certificates/verifyUpload.ts`

Public, unauthenticated. Extracts the credential embedded in an uploaded PDF (same mechanism as §23's offline-durability check) and cross-checks it against the current DB record for that `certId`. Deliberately does **not** echo `participantEmail` back in the `record` field for a public/unauthenticated caller (only what's already embedded in the caller's own file is ever revealed) — a documented sibling fix to a PII-leak concern, alongside §15's `/api/previews` auth change. `issuedAt` is deliberately excluded from the tamper-comparison (two independent clock reads from the same generation run are never expected to match exactly). Max upload size: 10 MB.

| # | Scenario | Steps | Expected result |
|---|---|---|---|
| 22.1 | Verified match | Upload a real, unmodified certificate PDF | `"Matches our records"` green box; all fields shown match the DB. **Verified 2026-07-27.** |
| 22.2 | Mismatch | Change the participant's name in the DB after the certificate was issued, then upload the (unchanged) original PDF | Amber `"Some details differ from our records"` box; current DB values shown as primary, with an "As embedded in this file:" list of the differing field(s) and their embedded values. Framed neutrally (record-correction is at least as likely as tampering), not as an accusation. **Verified 2026-07-27**: renamed participant, uploaded original PDF, saw `mismatchedFields: ["participantName"]` surfaced correctly, DB name shown as primary, original embedded name shown in the diff list. |
| 22.3 | Revoked | Set `revoked_at` on the certificate, then upload its PDF | Amber `"Revoked"` box — takes priority over the mismatch box in display order even if both conditions are true simultaneously. **Verified 2026-07-27.** |
| 22.4 | Not found | Delete the `certificate` row for a PDF's embedded `certId`, then upload it | Red `"No matching record found"` box; the embedded data is still shown as-is, from the file alone. **Verified 2026-07-27.** |
| 22.5 | Missing `pdf` field | `POST /api/verify/upload` with no file | `400 {"error":"Missing pdf file."}`. **Verified 2026-07-27.** |
| 22.6 | Non-PDF file | Upload a `.txt` file (renamed or not) | `400 {"error":"This doesn't look like a Cachet-issued certificate — no valid credential data could be found in the file."}` — deliberately generic, since the underlying failure modes range from a clean library error to a bare `TypeError` to a JSON parse error. **Verified 2026-07-27.** |
| 22.7 | Empty file | Upload a zero-byte file | `400 {"error":"Uploaded file is empty."}`. **Verified 2026-07-27.** |
| 22.8 | Oversized file (>10MB) | Upload an 11MB file | `413 {"error":"PDF is too large (max 10 MB)."}` — rejected via a `content-length` pre-check before the body is even parsed. **Verified 2026-07-27.** |

---

## 23. Certificate download & offline durability

`src/app/api/certificates/[certId]/download/route.ts`

| # | Scenario | Steps | Expected result |
|---|---|---|---|
| 23.1 | Valid download | curl a real certId's download URL, no auth | `200`, `content-type: application/pdf`, `content-disposition: inline; filename="certificate-<id>.pdf"`. **Verified 2026-07-27.** |
| 23.2 | Nonexistent | curl a bogus certId | `404 {"error":"Certificate not found"}` |
| 23.3 | **This is the single most important check in the entire plan: offline durability.** | Download a real certificate PDF. Extract the embedded `credential.json` attachment directly from the PDF file (`extractCredentialFromPdf` in `src/lib/pdf/generate.ts` — walks the PDF's `/Names/EmbeddedFiles` tree directly; `pdf-lib` has no public `getAttachments()` API) | The extracted JSON contains `certId`, `eventId`, `eventName`, `organizationName`, `participantName`, `participantEmail`, `issuedAt` — all correct, all extractable with zero server involvement. **Verified 2026-07-27**: downloaded a real cert, ran the extraction against the file alone, got back the exact correct credential. If this ever fails, the project's core design promise is broken. |

---

## Reporting format

Produce one table, one row per numbered scenario above (§3–§23), three columns: **Scenario**, **Result** (✅ PASS / ❌ FAIL / ⏭️ NOT RUN), **Evidence** (the actual command output, JSON, or a one-line description of what you actually observed — not a restatement of the expected result). Put §0's regression checks in their own table at the top of the report, since they're the highest-signal items.

At the end, list:
- Any scenario marked **[NEW]**, **[found live ...]**, or **[reasoned, not reproduced live]** above that you ran for the first time, and what you found.
- Any bug found that isn't already in §0, in the same format as §0's table, with enough detail (exact steps, exact observed output) for someone to fix it without re-deriving your repro.
- Anything you could not test and why.
- **If you discover any script or code path that silently discards environment-variable overrides** (like the `seed-dev.ts`/`worker.ts` pattern in §1) **before you've confirmed which database/mail/storage provider it's actually hitting, stop and verify before running it** — this exact mistake caused a real production data write during the 2026-07-27 pass. When in doubt, check `lsof`/`docker ps`/a direct read-only query before trusting that a shell-level override took effect.
