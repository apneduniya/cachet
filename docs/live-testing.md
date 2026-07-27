# Cachet — Live Testing Plan

This is the exhaustive, scenario-by-scenario plan for testing Cachet against a real running instance with a real browser (via `agent-browser`), not just `vitest`. It is meant to be followed by an agent — see `.agents/skills/live-test-cachet/SKILL.md` for how to invoke it.

**Provenance:** every route, status code, error message, and CSV row number below was verified by reading the actual source file or running the actual command on 2026-07-26 — none of it is recalled from memory. Where a scenario was *not* actually exercised as of that date (only reasoned about from the code), it is marked **[NEW — not yet run live]** rather than presented as already-verified. Do not silently upgrade a NEW item to "known-good" — run it and record what actually happened.

**Ground rule for whoever runs this: do not hallucinate results.**
- Never mark a row ✅ **PASS** without having actually executed that exact step in this session and observed the result.
- If you didn't run something (skipped, blocked, out of scope), write ⏭️ **NOT RUN** — do not infer it from this document's "expected result" column.
- If the actual output differs from expected in any way — wording, status code, count — mark it ❌ **FAIL** and quote the actual output. Do not round observed behavior up to match what was expected.
- Quote real command output / real JSON / real screenshot observations in your report, not paraphrases.

---

## 0. Known, already-fixed bugs — regression checks

These five were found by live testing on 2026-07-26 and fixed. Re-check all five every time this plan runs; they are the highest-value checks in this document because they're exactly the class of bug unit tests structurally cannot catch (rendering, cross-request state, prop staleness).

| # | Bug | Regression check |
|---|---|---|
| 1 | `/` showed Next.js's default starter page | Visit `/` unauthenticated → must end at `/login?next=%2Fevents`, never show "Get started by editing app/page.tsx" |
| 2 | One unencodable name (e.g. Devanagari) crashed the *entire* generate batch, permanently blocking everyone queued after it | Upload a CSV mixing Latin and non-Latin names, generate → Latin names succeed, non-Latin names appear in the `skipped` array with a reason, nothing crashes |
| 3 | Template `<img>` was CSS-scaled by Tailwind's `max-width:100%` reset, but click-to-place math assumed natural pixel size — every placed field landed in the wrong spot on templates wider than ~734px | Upload a template ≥1000px wide, read `getBoundingClientRect()` on the `<img>` — width must be exactly `min(naturalWidth, 700)`, never anything else. Click at a known percentage, generate, and confirm the name lands at that same percentage in the output PDF |
| 4 | Email text lost whitespace around interpolated values (e.g. "expires in 15minutes") — only inside the real route-handler render path, not in an isolated script | Read the actual generated `.local/emails/*.json`/`.html` for both `MagicLinkEmail` and `CertificateDeliveredEmail` — every interpolated value must have a space on both sides where the source text has one |
| 5 | After clicking "Approve," "Generate certificates" stayed disabled until a manual page reload | Approve a dry run, then check the Generate button's disabled state *without reloading* — must be enabled immediately |

---

## 1. Environment setup — read before doing anything else

**Safety rules, non-negotiable:**
- **Never touch a port or process you did not start yourself.** Before starting anything, check what's already running (`lsof -i :<port>`) and ask the user which port is safe to use if unsure. If the user already has `next dev` running on this project, do not try to start a second `next dev` — Next.js 16 has a project-level lockfile that will refuse a second instance even on a different port. Use `next build && next start -p <different-port>` instead, which is not subject to that lock.
- **Never run `kill`, `pkill`, or any process-termination command without the user's explicit go-ahead in this conversation.** If you started a background server for this testing session and want it stopped afterward, ask, or just tell the user which ports you left running and let them clean up.
- **Use `bun`**, not `npm`/`pnpm`/`yarn`, for every command in this project.
- **`.env.local` is only read at process boot.** Changing it does not affect an already-running `next dev`/`next start` process. After any env change, you must start a *new* process (which, per the rule above, may mean a new port).
- **Rebuild after every source change.** If you edit code while testing (e.g., to fix a bug you found), `next start` will keep serving the old `.next` build until you run `bun run build` again and restart.
- **Running `bun run test` with `DATABASE_URL` set truncates every table** (the integration tests' `afterEach`/`afterAll` hooks do this against whatever database `DATABASE_URL` points at). Run the automated suite *first*, before seeding any data for the live walkthrough — never in the middle of it, or your seeded fixtures disappear mid-test.

**Setup steps:**

1. Confirm a local Postgres is running and migrated:
   ```bash
   # if using docker: docker compose up -d
   bun run db:migrate
   ```
2. Create `.env.local` (or confirm one exists) with at minimum:
   ```
   DATABASE_URL=postgresql://<user>@localhost:5432/<db>
   STORAGE_PROVIDER=local
   MAIL_PROVIDER=dev
   MAIL_FROM_EMAIL=certificates@cachet.local
   MAIL_FROM_NAME="Cachet Dev"
   SESSION_SECRET=<any random string>
   ORGANIZER_ALLOWLIST=organizer@example.edu
   APP_BASE_URL=http://localhost:<PORT>   # must exactly match the port you actually run on
   ORG_NAME=Test College Tech Club
   ORG_SLUG=test-college-tech-club
   ```
   `MAIL_PROVIDER=dev` writes emails to `.local/emails/*.json` (and `.html`) instead of sending anything real. `STORAGE_PROVIDER=local` writes to `.local/storage/` instead of R2. Never point either at a real provider for this testing.
3. Run the non-browser checks first (see §2).
4. Build and start on a port you've confirmed is free:
   ```bash
   bun run build
   bun run start -- -p <PORT>
   ```
5. Confirm `agent-browser` is installed (`agent-browser --version`); if not, see its own skill for install steps. Use a dedicated `--session` name for this run, e.g. `--session cachet-livetest`.
6. Optionally seed a demo event: `bun scripts/seed-dev.ts` creates one event with a real template, one placed field, and 4 participants (including a Devanagari name, to exercise the unencodable-name path immediately). Requires `ORGANIZER_ALLOWLIST` to be set first.

---

## 2. Non-browser sanity checks (run first, before seeding anything)

| Check | Command | Expected |
|---|---|---|
| Typecheck | `bun x tsc --noEmit -p tsconfig.json` | No output, exit 0 |
| Lint | `bun run lint` | No problems reported |
| Full test suite | `DATABASE_URL=<local pg> bun run test` | All tests pass, 0 failed. (Do not hardcode an expected test *count* here — it will drift as the codebase changes. The bar is zero failures and zero unexpected skips.) |
| Suite without a DB | `unset DATABASE_URL && bun run test` | The `*.integration.test.ts` files report as skipped, not failed; everything else still passes |
| Production build | `bun run build` | Succeeds. In the route table: `/` and `/_not-found` are `○` (static); every other route (`/events`, `/events/[id]`, `/album`, `/verify/[certId]`, every `/api/*` route) is `ƒ` (dynamic). If `/events` ever shows `○`, that's bug #1's exact failure mode returning — it means newly created events won't appear without a full redeploy. |

---

## 3. Root routing & unauthenticated access

| # | Scenario | Steps | Expected result |
|---|---|---|---|
| 3.1 | Root redirect, unauthenticated | `agent-browser open http://localhost:<PORT>/` | Ends at `http://localhost:<PORT>/login?next=%2Fevents`. Never the default Next.js template. |
| 3.2 | `/events` blocked, unauthenticated | `agent-browser open http://localhost:<PORT>/events` | Redirects to `/login?next=%2Fevents` |
| 3.3 | `/events/[id]` blocked, unauthenticated | Open any real event id directly | Redirects to `/login?next=...` |
| 3.4 | `/api/events` blocked, unauthenticated | `curl -i http://localhost:<PORT>/api/events` | proxy.ts intercepts before the route handler runs; response is a redirect, not JSON |
| 3.5 | `/album` blocked, unauthenticated **[verify explicitly — implemented differently from 3.1–3.4]** | `agent-browser open http://localhost:<PORT>/album` with no session cookie | Redirects to `/login?next=/album`. Note: `/album` is **not** in proxy.ts's matcher (`["/events/:path*", "/api/events/:path*"]`) — its auth check is a page-level `redirect()` inside `src/app/album/page.tsx`, a different code path from 3.1–3.4. Confirm it independently rather than assuming proxy.ts coverage extends here. |

---

## 4. Auth: requesting a magic link

`src/app/api/auth/request-link/route.ts`

| # | Scenario | Steps | Expected result |
|---|---|---|---|
| 4.1 | Request link, allowlisted email | POST `/api/auth/request-link` with `{"email":"organizer@example.edu"}` (or via the `/login` form) | `200 {"ok":true}`. A new file appears in `.local/emails/` with `subject: "Your Cachet sign-in link"` |
| 4.2 | Request link, non-allowlisted email | Same, with an email not in `ORGANIZER_ALLOWLIST` | `200 {"ok":true}` — identical response shape, to avoid leaking which emails have accounts. Underlying user row gets `role: "participant"` (verify via DB if needed: `select role from "user" where email = '...'`) |
| 4.3 | Request link, empty/missing email | POST with `{}` or `{"email":""}` | `200 {"ok":true}`, no email sent, no error surfaced to caller |
| 4.4 | Email content — spacing regression (bug #4) | Read the generated email's `text` field | Must read `"...expires in 15 minutes and works once. If you didn't request it..."` with correct spacing on every word boundary, not `"15minutes"` |

## 5. Auth: verifying a magic link

`src/app/api/auth/verify/route.ts`

| # | Scenario | Steps | Expected result |
|---|---|---|---|
| 5.1 | Valid token, organizer | Extract the raw token from the emailed URL, `agent-browser open` it | Session cookie set; redirected to `/events` |
| 5.2 | Valid token, participant (non-allowlisted) | Same, for a non-allowlisted email | Redirected to `/album`, not `/events` |
| 5.3 | Missing token | Open `/api/auth/verify` with no `?token=` | Redirects to `/login?error=missing_token` |
| 5.4 | Garbage token | Open with `?token=not-a-real-token` | Redirects to `/login?error=invalid_or_expired` |
| 5.5 | Reused token | Open the *same* valid token URL a second time | Redirects to `/login?error=invalid_or_expired` — single-use enforced |
| 5.6 | Expired token **[NEW — not yet run live]** | This needs the 15-minute TTL to actually elapse, or a direct DB edit: `UPDATE magic_token SET expires_at = now() - interval '1 minute' WHERE token_hash = '<hash of the token you generated>'` (you cannot look up by raw token — only the hash is stored). Then open the (still un-used) link. | Redirects to `/login?error=invalid_or_expired` |

## 6. Role-based access control

| # | Scenario | Expected result |
|---|---|---|
| 6.1 | Organizer session hits `/events`, `/events/[id]`, any `/api/events/*` | All succeed |
| 6.2 | Participant session (claimed or logged in directly) hits any of the above | All redirect to `/login?next=...` — a valid session with the *wrong role* is treated the same as no session at all |
| 6.3 | Organizer-only routes reject via direct `fetch`, not just via disabled UI buttons | From the browser console (already authenticated as organizer), `fetch()` each `/api/events/[id]/*` action route directly, bypassing any client-side disabled-button state, and confirm the server-side guard (not just the UI) rejects invalid states. See §9 for the specific guard conditions to hit this way. |

## 7. Events: list & create

`src/app/api/events/route.ts`, `src/app/events/page.tsx`

| # | Scenario | Steps | Expected result |
|---|---|---|---|
| 7.1 | Empty list | Fresh org, no events yet | Page shows "No events yet." |
| 7.2 | Create event | Fill the name field, submit | `201`, redirects to `/events/<new id>` |
| 7.3 | Create with empty name | Submit with blank name (bypass the `required` HTML attribute via a direct `fetch` if needed) | `400 {"error":"name is required"}` |
| 7.4 | Create without organizer session | `fetch('/api/events', {method:'POST', body: JSON.stringify({name:'x'})})` with no cookie | Redirect from proxy.ts (not reaching the route's own 401 check) |
| 7.5 | Slug collision handling | Create two events with the exact same name, e.g. "Test Event" twice | Both succeed. First gets slug `test-event`; second gets `test-event-2` (verified against `src/app/api/events/route.ts`'s collision loop: it starts `attempt=1` and sets `slug = baseSlug-(attempt+1)` on the first conflict, so the second event is always `-2`, third would be `-3`) |
| 7.6 | List reflects state correctly | After template upload + dry-run approval on one event | That event's list row shows "Template configured" and "· Dry run approved"; an event without those shows neither |

## 8. Event detail page & template upload

`src/app/api/events/[id]/route.ts`, `.../template/route.ts`, `.../template-image/route.ts`, `src/lib/pdf/imageConversion.ts`

**Updated 2026-07-26:** template upload no longer gates on MIME type. Any format `sharp` can decode is converted server-side to PNG before storage (pdf-lib itself only has `embedPng`/`embedJpg` — verified against its `PDFDocument.d.ts`, no generic `embedImage` — so normalizing to one format removes the need for every downstream reader to guess from a file extension). Verified against this project's installed sharp build (`sharp.format`) and by running each format through the real conversion + PDF-generation pipeline on 2026-07-26: **PNG, JPEG, WebP, GIF (first frame only), AVIF, TIFF, SVG** all work. **Genuine HEIC/HEIF (the iPhone camera default) does not** — confirmed via `sharp.format.heif`, whose `input.fileSuffix` is `[".avif"]`, not `[".heic", ".heif"]`; the prebuilt libvips binary's HEIF support is scoped to the royalty-free AVIF codec only. The route detects a HEIC upload by its ISO-BMFF `ftyp` major brand and returns a specific, honest error instead of a confusing generic one.

| # | Scenario | Steps | Expected result |
|---|---|---|---|
| 8.1 | Valid event id | Open `/events/<real id>` | 200, workspace UI renders all 5 sections |
| 8.2 | Nonexistent event id | Open `/events/DOES-NOT-EXIST` | 404 page ("This page could not be found") — this is Next.js's `notFound()`, verify it's an actual 404 status, not a 200 with a "not found" *looking* page |
| 8.3 | `GET /api/events/[id]` valid / invalid | curl both | `200 {event: {...}}` / `404 {"error":"Event not found"}` |
| 8.4 | Upload PNG / JPEG | Upload each via the file input | `200`; `widthPx`/`heightPx` match the file's actual dimensions; `templatePageWidthPt`/`templatePageHeightPt` = `round(px * 0.75)` (96 DPI assumption — verify the arithmetic) |
| 8.5 | **[NEW]** Upload WebP, GIF, AVIF, TIFF | Upload each format | `200`, same as 8.4 — stored template is always converted to PNG (`templates/<eventId>/template.png` regardless of source format) |
| 8.6 | **[NEW]** Upload SVG with explicit `width`/`height` | Upload an SVG whose root element states real pixel dimensions | Rasterized at (approximately) those dimensions |
| 8.7 | **[NEW]** Upload SVG with only a `viewBox` (no explicit width/height), or an SVG smaller than 1200px wide | Upload it | Rasterized at **at least 1200px wide**, not at the tiny viewBox/stated size — confirmed via `src/lib/pdf/imageConversion.ts`'s density-based upscale, which re-renders at a higher DPI when the natural output would be too small to use as a full-page template |
| 8.8 | **[NEW]** Upload a genuine HEIC/HEIF photo (e.g. straight off an iPhone, unconverted) | Upload it | `400`, error specifically mentions HEIC/HEIF and iPhone, telling the organizer to export as PNG/JPEG first — not a generic decode-failure message |
| 8.9 | Upload a non-image file (`.txt`, corrupt binary, etc.) | Upload it | `400`, error starts with `"Couldn't read this as an image:"` followed by sharp's own message (e.g. `Input buffer contains unsupported image format`) |
| 8.10 | Upload with no file | POST with no `image` field | `400 {"error":"Missing image file"}` |
| 8.11 | `GET /api/events/[id]/template-image`, template exists | curl it | `200`, `content-type: image/png` (always — every stored template is PNG now), body is the actual image bytes |
| 8.12 | `GET .../template-image`, no template yet | curl on a fresh event | `404 {"error":"No template uploaded"}` |
| 8.13 | **Regression: display size (bug #3)** | After uploading a template ≥1000px wide, run in the browser console: `document.querySelector('img[alt="Certificate template"]').getBoundingClientRect()` | `width` is exactly `min(naturalWidthPx, 700)`; `height` is exactly `naturalHeightPx * (width/naturalWidthPx)` |
| 8.14 | **[NEW]** Vercel bundling check | Deploy to Vercel for the first time (or redeploy after this change) and upload a template on the live deployment | Must succeed — `sharp` is a native-binary dependency, and while it built and ran correctly locally (verified 2026-07-26) and is Next.js's own officially recommended image library, Vercel's function bundler has had documented file-tracing issues with `sharp` in some past versions. This has **not** been verified on an actual Vercel deployment; treat first real deploy as the real test. |

## 9. Field placement

`src/app/api/events/[id]/fields/route.ts`

| # | Scenario | Steps | Expected result |
|---|---|---|---|
| 9.1 | Click-to-place, then save | Dispatch a `MouseEvent('click', {clientX, clientY})` on the template `<img>` at a known offset from its bounding rect, click "Save field position" | Marker overlay appears exactly at the click position; `POST /api/events/[id]/fields` returns `200` |
| 9.2 | Save fields before template dimensions exist | `fetch` the fields endpoint directly on an event with no template uploaded | `400 {"error":"Upload a template image before placing fields"}` |
| 9.3 | Unsupported font | POST fields with `"font":"ComicSans"` (not one of `Helvetica`, `Helvetica-Bold`, `Times-Roman`, `Times-Bold`, `Courier` — see `FONT_CHOICES` in `src/lib/pdf/fonts.ts`) | `400 {"error":"Unsupported font: ComicSans"}` |
| 9.4 | Position round-trips across reload | Save a field, reload the event page, screenshot the marker position | Marker reappears at the same visual position it was saved at (within a few px of rounding) — this is the `pdfToDom`/`pdfFontSizeToDom` reconstruction path, and the whole point of bug #3's fix |
| 9.5 | End-to-end position correctness | Click at a specific % of the image (e.g. exactly 10%,10%), save, generate a real certificate, download and read the PDF | The name text visually appears at ~10% from left/top of the page — the strongest possible check, since it walks the full click → save → generate → PDF pipeline |

## 10. Participants CSV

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

That's 6 excluded rows out of 50 → **`excludedCount: 6`, `inserted: 44`, `updated: 0`, `totalParticipants: 44`** on a fresh event. If any of these numbers differ, something in `validateCsv` or `upsertParticipants` changed — don't just note the new number, treat it as a potential regression and check why.

| # | Scenario | Steps | Expected result |
|---|---|---|---|
| 10.1 | Upload the adversarial fixture, fresh event | Upload `fixtures/adversarial.csv` | Exactly matches the table above |
| 10.2 | Re-upload the same fixture | Upload it again on the same event | `inserted: 0`, `updated: 44` — every previously-valid row matched by case-insensitive email and updated, not duplicated. `totalParticipants` unchanged at 44 |
| 10.3 | **[NEW]** Re-upload after a real send | Generate + send certificates for at least one participant (status reaches `SENT`), then re-upload a CSV that includes that same participant with a *changed name* | The participant's `name` updates; their existing `certificate`/`delivery` row is untouched (still `SENT`, not reset to `QUEUED` or duplicated) — confirms upsert never disturbs delivery history |
| 10.4 | Empty CSV file | Upload a zero-byte / empty file | `400 {"ok":false,"fatalError":"The CSV file is empty."}` |
| 10.5 | Unrecognized headers | Upload a CSV/text file with no `Name`/`Email`-like headers | `400 {"ok":false,"fatalError":"Could not find an email column automatically...","detectedHeaders":{"name":null,"email":null}}` |
| 10.6 | Missing file field | POST with no `csv` field | `400 {"error":"Missing csv file"}` |
| 10.7 | `GET /api/events/[id]/participants` | curl it | `200 {participants: [...]}` sorted by name |

## 11. Dry run

`src/lib/certificates/dryRun.ts`, `src/app/api/events/[id]/dry-run/route.ts`

| # | Scenario | Steps | Expected result |
|---|---|---|---|
| 11.1 | Dry run with real participants | Run dry run on an event with ≥3 participants | Uses the **first 3 participants ordered by id** (not upload order — verify this if it matters for your test setup); generates 3 preview PDFs, uploads them under `previews/<eventId>/`, emails the organizer with links, returns `{previews: [{previewId, participantName}, ...]}` |
| 11.2 | **[NEW]** Dry run with zero participants | Create a fresh event, upload a template + field, run dry run *before* uploading any CSV | Falls back to synthetic names: `"Sample Participant One"`, `"Sample Participant Two"`, `"Sample Participant Three"` (see `SAMPLE_NAMES` in `src/lib/certificates/dryRun.ts`) — this path has not been exercised live; confirm it actually works, not just that the code exists |
| 11.3 | Dry run without a template | `fetch` the dry-run endpoint on an event with no template | `400`, error matches `/template is not fully configured/i` |
| 11.4 | Preview PDF content | Download a preview PDF and read it | Name appears at the placed field position; the footer text reads `Certificate ID: PREVIEW-<ulid> · Verify at <APP_BASE_URL>/verify/PREVIEW-<ulid>` — note the `PREVIEW-` prefix, which distinguishes it from a real certificate id |
| 11.5 | `GET /api/previews/[eventId]/[previewId]`, valid | curl it | `200`, `content-type: application/pdf` |
| 11.6 | Same, nonexistent previewId | curl a made-up id | `404 {"error":"Preview not found or expired"}` |
| 11.7 | Approve | Click "Approve" | `200`; DB `dry_run_approved_at` becomes non-null; **UI "Generate certificates" button enables without a page reload** (bug #5 regression check — check this specifically, don't just check the DB) |
| 11.8 | Approve nonexistent event | `fetch` approve-dry-run on a bogus id | `404 {"error":"Event not found"}` |

## 12. Generate

`src/lib/certificates/generate.ts`, `src/app/api/events/[id]/generate/route.ts`

| # | Scenario | Steps | Expected result |
|---|---|---|---|
| 12.1 | Generate before approval | `fetch` generate on an unapproved event | `400`, error matches `/dry run has not been approved/i` |
| 12.2 | Generate after approval, no template | Create a fresh event and call `POST /api/events/[id]/approve-dry-run` directly (it has no guard requiring a template or a prior dry run — confirmed by reading `src/app/api/events/[id]/approve-dry-run/route.ts`), then call generate. The UI can't reach this state on its own since "Approve" only appears after a dry run, which requires a template — this scenario is API-only by construction. | `400`, error matches `/template is not fully configured/i` — confirms this guard is independent of the approval guard, not just skipped because approval already failed |
| 12.3 | Generate happy path | Approve + generate on a fully configured event | `{generated, remaining, overflowWarnings: [], skipped: []}`; certificate + delivery (`QUEUED`) rows created 1:1 with participants |
| 12.4 | Idempotency | Run generate again immediately after 12.3 completes (`remaining: 0`) | `{generated: 0, remaining: 0}` — re-running never creates duplicate certificates. Verify via DB: `select count(*), count(distinct participant_id) from certificate where event_id = '<id>'` — the two counts must be equal |
| 12.5 | **[NEW]** Chunking boundary | Generate certificates for an event with **more than 20** valid participants (the `CHUNK_SIZE` constant in the generate route) — the adversarial fixture's 44 valid rows are a ready-made source for this | The first API call generates exactly 20 and reports `remaining` = (total − 20); the second call generates the rest. If your UI-driven test calls this in a loop until `remaining` hits 0, confirm it actually took multiple calls, not one |
| 12.6 | Skip unencodable names | Generate on an event whose participants include a non-Latin name (from the adversarial fixture or the seed script) | Latin-named participants get certificates; the non-Latin one appears in `skipped: [{participantId, name, reason}]` with `reason` matching `/cannot render/i`; **no exception propagates and no other participant is affected** — this is bug #2's exact regression case |
| 12.7 | Skipped participant never blocks progress on re-run | Re-run generate after 12.6 | `generated: 0` (nothing new to do), but `skipped` is reported again on this call too — it does not silently disappear, and it does not get treated as "done" |
| 12.8 | UI stops looping on zero progress | Watch the "Generate certificates" button's client-side loop when a `skipped`-only batch is hit | The loop must stop as soon as a call returns `generated: 0`, regardless of `remaining` — otherwise it calls the endpoint forever. Confirm the amber warning box appears listing the skipped participant(s) and their reasons |
| 12.9 | Overflow / auto-shrink | Place a field with `maxWidthPt` set narrow enough that a long name overflows it, then generate for that participant | `overflowWarnings` includes an entry with `usedSizePt < requestedSizePt`; if the name is so long even the font floor (8pt) doesn't fit, `stillOverflowing: true` |

## 13. Delivery dashboard

`src/app/api/events/[id]/deliveries/route.ts`

| # | Scenario | Expected result |
|---|---|---|
| 13.1 | Fetch counts | `200 {counts: {QUEUED, SENDING, SENT, FAILED, BOUNCED, REVIEW}}` — **all six keys always present**, even at 0, never omitted |
| 13.2 | Counts match reality after generate | `QUEUED` equals the number just generated |
| 13.3 | Counts match reality after send | `QUEUED` decreases, `SENT` increases by the same amount (assuming no failures) |

## 14. Worker / sending

`scripts/worker.ts`, `src/lib/queue/worker.ts`

| # | Scenario | Steps | Expected result |
|---|---|---|---|
| 14.1 | Send happy path | `bun run send` with `QUEUED` rows present | `{sent: N, failed: 0, ..., stopReason: "batch_empty"}`; each recipient gets a real, correctly personalized email in `.local/emails/` |
| 14.2 | Nothing to send | `bun run send` with zero `QUEUED` rows | `{sent: 0, stopReason: "batch_empty"}`, exits cleanly, no error |
| 14.3 | Idempotency | Run `bun run send` twice in a row | Second run sends 0 — a `SENT` row is never re-sent |
| 14.4 | **[NEW]** Event-scoped send | Create two events, both with `QUEUED` deliveries. Run `bun run send --event <event-A-id>` — verified empirically that `bun run <script> <extra args>` forwards args to the underlying command without needing a `--` separator, so this form works directly | Only event A's rows get claimed and sent; event B's `QUEUED` rows are untouched |
| 14.5 | Per-email claim token uniqueness | Compare the `token=` query param across two different recipients' delivery emails from the same send | Every recipient gets a distinct token — confirm none are reused across people |
| 14.6 | Certificate download URL correctness | Compare `certificateDownloadUrl` in each email against that recipient's actual `certificate.id` in the DB | They must match — this is the row-misalignment class of bug the whole plan was built around avoiding; a mismatch here means someone got a link to a different person's certificate |

## 15. Claim flow

`src/lib/claims/service.ts`, `src/app/api/claim/verify/route.ts`

| # | Scenario | Steps | Expected result |
|---|---|---|---|
| 15.1 | Claim happy path | Open a real claim link from a delivery email | Session cookie set; redirected to `/album`; a `claim` row created linking that participant to a (possibly new) `user` |
| 15.2 | Reused claim token | Open the same claim link again | Redirects to `/login?error=invalid_or_expired` |
| 15.3 | Missing / garbage token | Open `/api/claim/verify` with no token, or a made-up one | `/login?error=missing_token` / `/login?error=invalid_or_expired` respectively |
| 15.4 | **[NEW]** Cross-event claim | Give the same email participant rows in **two different events**, generate+send both, then claim via **either one's** token | Both events' certificates appear in `/album` after a single claim — `verifyClaimToken` links *every* participant row matching that email across all events, not just the one whose token was used. This is a real, documented design choice (see `src/lib/claims/service.ts`'s docstring) that has not been exercised live; confirm it actually behaves this way |
| 15.5 | Already-claimed participant, second claim attempt for the same person | Claim once, then have the *same person* somehow trigger a second claim token for the same participant row (e.g. request another delivery resend) and use it | No duplicate `claim` row (unique constraint on `participant_id`); the service catches the conflict and treats it as already-claimed rather than erroring |

## 16. Album

`src/app/album/page.tsx`

| # | Scenario | Expected result |
|---|---|---|
| 16.1 | Album with ≥1 claim | Lists each claimed certificate with event name, org name, and a working Download link |
| 16.2 | Album with 0 claims | "No certificates claimed yet." |
| 16.3 | **Known, honest gap:** stamp labels | Nothing in the current UI ever creates a `stamp` row or sets `participant.stamp_id` — the Album query left-joins `stamp` for a label, but as of this writing that join will always be null. Don't report this as a bug if you see it; it's an unbuilt feature (stamps/collections are explicitly out of v1 per `docs/idea-routing-brief.md`), not a defect. Do flag it if the UI *crashes* rather than just omitting the label. |

## 17. Public verify page

`src/app/verify/[certId]/page.tsx`

| # | Scenario | Steps | Expected result |
|---|---|---|---|
| 17.1 | Valid certificate | Open `/verify/<real certId>` | Green "Valid certificate" card with correct name, event, org, issue date, and certificate ID |
| 17.2 | Nonexistent certificate | Open `/verify/DOES-NOT-EXIST` | Red "Not found" card. Confirmed via source: `src/app/verify/[certId]/page.tsx` has no `notFound()` call — this is a plain conditional render, so the HTTP status is a normal `200`, not `404`, even though the content says "Not found." Don't assert a 404 status code here. |
| 17.3 | **[NEW]** Revoked certificate | No UI sets `revoked_at`. Set it directly: `UPDATE certificate SET revoked_at = now() WHERE id = '<real certId>'`, then open its verify page | Amber "Revoked" card, explicitly stating the PDF may still exist elsewhere but is no longer considered valid |

## 18. Certificate download & offline durability

`src/app/api/certificates/[certId]/download/route.ts`

| # | Scenario | Steps | Expected result |
|---|---|---|---|
| 18.1 | Valid download | curl a real certId's download URL, no auth | `200`, `content-type: application/pdf`, `content-disposition: inline; filename="certificate-<id>.pdf"` |
| 18.2 | Nonexistent | curl a bogus certId | `404 {"error":"Certificate not found"}` |
| 18.3 | **This is the single most important check in the entire plan: offline durability.** | Download a real certificate PDF. With the app **not running**, or at minimum without making any further request to it, extract the embedded `credential.json` attachment directly from the PDF file (see `extractCredentialFromPdf` in `src/lib/pdf/generate.ts` for the exact extraction method — it walks the PDF's `/Names/EmbeddedFiles` tree directly; pdf-lib has no public `getAttachments()` API) | The extracted JSON contains `certId`, `eventId`, `eventName`, `organizationName`, `participantName`, `participantEmail`, `issuedAt` — all correct, all extractable with zero server involvement. If this ever fails, the project's core design promise (a certificate remains valid even if the whole app disappears) is broken. |

---

## Reporting format

Produce one table, one row per numbered scenario above (§3–§18), three columns: **Scenario**, **Result** (✅ PASS / ❌ FAIL / ⏭️ NOT RUN), **Evidence** (the actual command output, JSON, or a one-line description of what you actually observed — not a restatement of the expected result). Put the five regression checks from §0 in their own table at the top of the report, since they're the highest-signal items.

At the end, list:
- Any scenario marked **[NEW]** above that you ran for the first time, and what you found.
- Any bug found that isn't already in §0, in the same format as §0's table, with enough detail (exact steps, exact observed output) for someone to fix it without re-deriving your repro.
- Anything you could not test and why (e.g., "15.4 requires two events with the same participant email — not set up this run").
