# Cachet — Prior Art Survey

**Method:** `gh api repos/<name>` and `gh search repos` (authenticated), plus web search to surface candidates. All numbers verified **2026-07-26**. Star counts and push dates move — re-check before relying on them.

**Honest limit on "code quality":** I scored on repo structure, dependency choices, license, activity, and a sample of source files (`certo` backend/frontend trees; `MailMyCertficate` service layer and `emailService.ts`). I did **not** run any of these, audit them for bugs, or review them end to end. Where I say "clean," I mean the structure and the code I read looked sane — not that it's been audited.

## Headline

**There is no good drop-in fork target for this.** The field splits four ways, and nothing sits in the middle:

1. **Student scripts** (20–70★, Python + Pillow + smtplib) — do the merge-and-mail job, no persistence, no claim flow, not a base.
2. **Open Badges servers** (Badgr lineage, Django) — heavyweight, and the upstream reference implementation is no longer resolvable.
3. **`certo`** — the only project actually aimed at event organizers issuing credentials. Right concept, wrong stack for you, small and semi-stale.
4. **High-quality generic infrastructure** — excellent parts (PDF, SVG, email, dynamic badges), none of it the product.

**The gap none of them fill:** not one treats the PDF as the credential of record. Every project here assumes the server stays up — which is exactly the durability rule in the concept brief. That part you build yourself regardless of what you start from.

## Candidates, scored against Cachet's v1 scope

| Repo | ★ / last push / license | Stack | What it actually gives you | Gaps vs. our v1 | Verdict |
|---|---|---|---|---|---|
| [Schroedinger-Hat/certo](https://github.com/Schroedinger-Hat/certo) | 21★ · commit 2026-01-28 · **AGPL-3.0** · 25 open issues | Strapi (TS) backend + **Nuxt 3 / Vue** frontend | Closest concept match by far. Pages map ~1:1 to us: `issue`, `verify`, `profile`, `linkedin`, `dashboard`, `credentials`. Backend models the OB 3.0 domain properly: achievement, credential, endorsement, evidence, profile, revocation-list. | Vue not React. No CSV bulk path, no email delivery, no stamp/collection concept. Six months since last commit; 7 forks, tiny community. AGPL is network-copyleft. | **Read it, don't fork it.** Best available reference for credential/verification semantics. |
| [Akshatthakur22/MailMyCertficate](https://github.com/Akshatthakur22/MailMyCertficate) | 14★ · 2026-07-25 · MIT · 0 open issues | **Next.js + TS + Tailwind**, zustand, pdf-lib, papaparse, dexie, jszip; Python serverless `api/` | The closest stack match, and tidier than 14★ suggests: real service layer (`csvService`, `templateService`, `certificateService`, `emailService`, `zipService`) and `core/{db,engine,queue,worker}`. Sends via the organizer's own Gmail OAuth — zero email bill. | Entirely client-side (IndexedDB) — no server, no accounts, no claim flow, no profiles. `__pycache__` committed; one no-op stub kept "for API compatibility". Note the repo name is misspelled. | **Read the editor + CSV + merge path.** Not a platform base. |
| [bearlike/REMS-For-Organisations](https://github.com/bearlike/REMS-For-Organisations) | 164★ · 2026-07-21 · MIT · 1 open issue | Python, HTML | Literally your use case — a college club system (SVCE ACM) with bulk mailer, certificate generator, link shortener. Actively maintained. | Not a modern web app; no claim flow, no profiles, no stamps. 11 MB repo. | **Read for the club workflow**, not the code. |
| [vigneshshettyin/Flask-Generate-Certificate](https://github.com/vigneshshettyin/Flask-Generate-Certificate) | 61★ · 2024-10-15 · MPL-2.0 · 12 open issues | Flask | Bulk generation *plus verification* — one of the few that does both. | Stale ~2 years. Wrong stack. | Skip. |
| [fedora-infra/tahrir](https://github.com/fedora-infra/tahrir) | 86★ · 2026-07-24 · no SPDX license detected · 31 open issues | Python / JS | Powers Fedora Badges in production — a real, long-running badge system with earner profiles and collections. Proof the "Album" model works at scale. | Old-style Python web app; Open Badges 2.0 era; unclear licensing. | **Read for the collection/profile model.** |
| [open-educational-badges/badgr-server](https://github.com/open-educational-badges/badgr-server) | 6★ · 2026-07-23 · AGPL-3.0 · 40 open issues | Django | The only *actively pushed* Badgr fork. Full OB 2.0 issuing server. | Enormous relative to our scope. Community fork, not upstream. | Skip — too heavy for a club project. |
| [documenso/documenso](https://github.com/documenso/documenso) · [papermark/papermark](https://github.com/papermark/papermark) | 14.1k★ / 8.8k★ · both 2026-07-26 · AGPL-3.0 / no SPDX | Next.js + TS | Production-grade reference for the PDF + email + open-tracking patterns you need (Papermark's view tracking ≈ your "opened/downloaded" metrics). | Different products; forking either means inheriting a large monorepo. | **Read for patterns.** |

### On Badgr

`concentricsky/badgr-server` and `concentricsky/badgr-ui` — the original Open Badges reference implementation — **do not resolve at their original paths** (404 via `gh api`, which follows renames; I confirmed it follows redirects because `calcom/cal.com` resolved to `calcom/cal.diy` in the same run). So: gone or made private, not renamed. Only community forks remain, and most (`fedora-infra`, `edubadges`) are archived. Don't plan around upstream Badgr.

## Building blocks (all verified, all genuinely good)

| Library | ★ / last push / license | Use in Cachet |
|---|---|---|
| [Hopding/pdf-lib](https://github.com/Hopding/pdf-lib) | 8.5k★ · 2024-07-17 · MIT · 317 open issues | **Supports `attach()` / `PDFEmbeddedFile`** — verified in source. This is what makes the durability rule possible: embed the signed credential JSON inside the PDF itself. Stale but stable. |
| [diegomura/react-pdf](https://github.com/diegomura/react-pdf) | 16.7k★ · 2026-07-10 · MIT | Actively maintained alternative for *laying out* the certificate in React. Weaker on arbitrary file embedding — likely pair it with pdf-lib rather than choose between them. |
| [vercel/satori](https://github.com/vercel/satori) | 13.7k★ · 2026-07-24 · MPL-2.0 | HTML/CSS → SVG. The Postcard social card and the stamp compositing. |
| [resend/react-email](https://github.com/resend/react-email) | 19.5k★ · 2026-07-24 · MIT | The delivery email and magic-link email as React components. |
| [badges/shields](https://github.com/badges/shields) | 27.0k★ · 2026-07-26 · Apache-2.0 | Reference for the dynamic SVG endpoint (caching headers, GitHub's image proxy behaviour). |
| [anuraghazra/github-readme-stats](https://github.com/anuraghazra/github-readme-stats) | 79.8k★ · 2026-07-01 · MIT | The canonical "user-specific SVG in a README" implementation — closest existing thing to `/api/user/:name/stamps.svg`. |

## Recommendation

Start clean: `create-next-app` + Tailwind/shadcn + Postgres + **pdf-lib** + **Resend/react-email**, and lift patterns rather than repos.

- **`certo`** → credential and verification semantics (its `verify` and `issue` pages are worth reading line by line).
- **`MailMyCertficate`** → the template editor, CSV parsing, and merge loop; its service-layer split is a reasonable shape to copy.
- **`tahrir`** → how earner profiles and collections actually get modelled.
- **`github-readme-stats`** → the SVG endpoint.

Forking `certo` would mean adopting Strapi, Nuxt, Vue, and AGPL to get a data model you can read for free in an afternoon. Not worth it at this scope.
