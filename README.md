# Cachet

Bulk-issue certificates for college events, each paired with a collectible Stamp. Non-commercial, single-college project — see `docs/idea-routing-brief.md` for the concept and `docs/prior-art.md` for what already exists in this space.

## Getting started

```bash
bun install
docker compose up -d          # or your own local Postgres
bun run db:migrate
cp .env.example .env.local    # fill in DATABASE_URL, SESSION_SECRET, ORG_NAME, ORG_SLUG, ORGANIZER_ALLOWLIST, APP_BASE_URL
bun scripts/seed-dev.ts       # optional -- creates a demo event to click through
bun run dev
```

Outside production, `MAIL_PROVIDER=dev` and `STORAGE_PROVIDER=local` are the defaults — everything runs without any real Brevo/AWS/R2 credentials. Emails land in `.local/emails/`, files in `.local/storage/`.

## Sending certificates

Generating a certificate and actually emailing it are two separate steps — see `HANDOVER.md`. Short version: `/events/[id]` generates and queues; `bun run send` (or the GitHub Action) drains the queue.

## Tests

```bash
bun run test                              # unit tests, no DB needed
DATABASE_URL=... bun run test             # also runs the live-Postgres integration tests
```

## More

- `docs/idea-routing-brief.md` — the concept and scope decisions
- `docs/prior-art.md` — what was surveyed before building from scratch
- `HANDOVER.md` — accounts, env vars, operations, known gaps
