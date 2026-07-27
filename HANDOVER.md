# Handover

Cachet is a non-commercial club project. This file exists so whoever inherits it (when the current maintainer graduates) can actually run it. Keep it up to date.

## The one rule that matters

**A certificate PDF must remain valid even if this entire app disappears.** Every certificate has the issuer, event, participant, and date embedded inside the PDF itself (`lib/pdf/generate.ts`, the `attach()` call). Never remove that. The hosted site — Album, verify page, SVG endpoint — is a bonus layer allowed to die; the PDF is not.

## Accounts this depends on

All of these should be owned by the **club**, not an individual's personal account:

- **GitHub org** — hosts the repo and runs `.github/workflows/send.yml`.
- **Neon** (or any Postgres) — `DATABASE_URL`. Neon's free tier auto-resumes after idle, which matters because this app is only used a few times a year.
- **Cloudflare R2** — `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`. Stores template images and certificate PDFs. Kept private; served through app routes.
- **Vercel** (or wherever it's deployed) — hosts the Next.js app.
- **Brevo** — `BREVO_API_KEY`. Default email sender, 300/day free, no approval needed.
- **Domain** — used for `APP_BASE_URL` and email sending domain (SPF/DKIM/DMARC).

## Environment variables

See `.env.example` for the full list with comments. The ones you cannot skip:

- `DATABASE_URL`, `SESSION_SECRET`, `APP_BASE_URL`, `ORG_NAME`, `ORG_SLUG`, `ORGANIZER_ALLOWLIST`
- `MAIL_PROVIDER` (`brevo` in production), `MAIL_FROM_EMAIL`, `MAIL_FROM_NAME`, `BREVO_API_KEY`
- `STORAGE_PROVIDER=r2` in production, plus the `R2_*` values

## Running it locally

```bash
bun install
# Postgres: use Docker (docker compose up -d) or a local install
bun run db:migrate
cp .env.example .env.local   # fill in DATABASE_URL, SESSION_SECRET, ORG_NAME, ORG_SLUG, ORGANIZER_ALLOWLIST, APP_BASE_URL
bun run dev
```

With `MAIL_PROVIDER=dev` and `STORAGE_PROVIDER=local` (the defaults outside production), nothing needs real credentials — emails land in `.local/emails/`, files land in `.local/storage/`.

`scripts/seed-dev.ts` creates a demo event with a real template, a field, and a few participants (including a non-Latin name, to exercise the "unsupported script" path) so you have something to click through immediately: `bun scripts/seed-dev.ts`.

## Sending certificates (the worker)

Certificates don't email themselves — a separate worker drains the send queue, respecting the mail provider's daily quota:

- **GitHub Actions**: Actions tab → "Send certificates" → Run workflow. Optionally scope it to one event's ID.
- **Local/manual fallback**: `bun run send` (or `bun run send -- --event <id>`), same code path as the Action.

It's always safe to re-run. Every stop condition (quota hit, batch done, rate-limited) is a clean stop, not a crash — see `lib/queue/worker.ts` for exactly why.

Rows that land in **REVIEW** status need a human to check the provider's dashboard and decide manually — the worker never auto-retries those, on purpose (see the plan for why).

## Known gaps (deliberately out of scope for v1)

- **Non-Latin names are not renderable.** pdf-lib's standard fonts can't encode Devanagari, Tamil, Arabic, etc. Affected participants are skipped during generation (not silently mis-rendered, not crashed) and reported in the UI — someone has to transliterate the name and re-upload.
- **Template uploads accept any image format sharp can decode** (PNG, JPEG, WebP, GIF, AVIF, TIFF, SVG) **except genuine HEIC/HEIF** (the iPhone camera default). Confirmed via `sharp.format.heif`: the prebuilt binary's HEIF support is scoped to the royalty-free AVIF codec only, not real HEIC. The upload route detects a HEIC file and returns a specific error telling the organizer to export as PNG/JPEG first. This was verified locally (2026-07-26) but **not yet on an actual Vercel deployment** — `sharp` is a native-binary dependency, and Vercel's function bundler has had documented file-tracing issues with it in the past (it's also Next.js's own officially recommended image library, so this is a well-trodden path, just not one this project has personally exercised in production yet).
- **No public Album profile page or "publish" toggle yet.** `/album` shows a participant's own claimed certificates once they're logged in; there's no shareable public page, GitHub SVG badge endpoint, LinkedIn deep link, or Postcard image yet. The schema (`claim.published`) already has the flag for this.
- **No collections/sets, no leaderboards.** Intentionally deferred — see `docs/idea-routing-brief.md`.
- **Certificates aren't cryptographically signed.** The embedded JSON proves *we issued it*, not non-repudiation. Fine at this scale; upgrade later if it ever matters.

## If something breaks

- Delivery stuck? Check `/events/[id]` → delivery dashboard for counts, especially `REVIEW`.
- Generation stuck on one person? Check the "skipped" list the UI shows after a generate run.
- Worker not running? Check the GitHub Action's run history, or just run `bun run send` locally with the real `.env` values.
