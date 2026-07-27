> Supersedes the earlier commercial framing. This is a non-commercial, community project for one college's events.

# Cachet — Idea Routing Brief

*College event certificates + collectible stamps.*

## Scope
- **Domain:** product (personal / community, non-commercial)
- **Stage:** rough-concept, constraints now clear
- **Strongest unknown:** concept-scope — how small v1 can be and still feel good
- **Downstream target:** `task-planning`
- **Confidence:** high

## Chosen mode
`concept-shaping`

## What matters most now
- **A single college is the best possible environment for a collectible system, not the worst.** The network already exists — the same few hundred students, ~15 events a year, 3–4 clubs. Collections and sets work on day one. The earlier advice to cut them was about a commercial product acquiring unrelated organizers; it does not apply here.
- **Durability is the real constraint, not cost.** You are issuing artifacts people put on permanent professional profiles. When you graduate and the domain lapses, every verification link, every LinkedIn "issued by," and every README SVG 404s — and takes their credential with it.
- **Every dependency is a thing future-you has to keep alive alone.** With no revenue, the design goal is the fewest moving parts that still produce something students want to display.
- **Assumption:** "community product" means free and for the community, not multi-tenant SaaS. Build a single-college instance; keep college name, logo, and domain in env config so another club could self-host later.

## Recommended artifact
`concept brief`

## Concept summary
**Certificates worth keeping, stamps worth collecting, for one college's events.** CSV in, designed certificates out by email, each with a stamp the student claims to a personal Album — and a certificate that stays valid even if the site disappears.

## Artifact contents

| Section | Decision | Why it matters now |
|---|---|---|
| **Durability rule** | The certificate must be valid without the server. Issuer, event, date, and recipient embedded in a self-contained PDF. The hosted Album, verification page, and SVG endpoint are bonuses that are *allowed to die*. | This is the one design rule that survives your graduation. Everything else is negotiable. |
| **Ownership** | Club-owned domain, email, and hosting accounts — not your personal ones. Written handover note in the repo. | A credential platform on a personal account has a graduation date. |
| **Collections** | Back in. Per-club sets (e.g. Android / Flutter / ML / Cloud) with a completion stamp. | Cooperative, and it's exactly how a college club's event calendar already works. |
| **Leaderboards** | Out. Public ranked "top collector" names classmates and rewards attendance volume, not achievement. | Sets are cooperative; rankings are competitive. In a closed community that difference is felt. |
| **Stamp creation** | Upload a PNG. No AI pipeline. | ~15 events/year — the organizer makes the stamp by hand in any tool. Deletes an API key, a billing account, a job queue, retries, and content-safety worries. |
| **Rarity** | Earned roles only — Winner, Runner-up, Speaker, Mentor, Volunteer, Organizer. No cosmetic per-person variants. | Same reasoning as before, and now also: it's free. |
| **Auth** | Magic link sent to the address on the certificate. No Clerk, no OAuth, no passwords. | The email *is* the identity binding that makes a stamp mean something. Cheapest correct answer. |
| **Album privacy** | Unlisted by default; the student chooses to publish. | A public page with a real student's name, college, and event history is a public record about a mostly-young person. Their call, not the default. |
| **Cost posture** | Must fit free tiers at this scale. The domain is the only guaranteed recurring cost. | Anything that needs a credit card on file is a thing that lapses. |
| **Lexicon** | Certificate · **Stamp** · **Album** (profile + collection) · **Mailbox** (delivery/claim only) · **Postcard** (share image). Drop Seal, Archive, Letter, "Open Mail". | Unchanged — one noun per concept. |
| **Naming** | **Cachet.** A cachet is the commemorative design printed on an envelope for an event — collected as an art form — and in plain English it means prestige. Decided; the CachetHQ status-page collision is accepted as a known discoverability cost. | Locked. Don't reopen. |
| **Brand vs. UI noun** | "Cachet" is the product name only. The collectible stays **Stamp** in every user-facing string. | Philatelically the cachet *is* the collectible mark, so the two words compete. Students know "stamp"; keep the brand out of the lexicon. |

## v1 scope boundary
**In:** CSV upload · certificate template + merge · PDF generation · email delivery · claim via magic link · stamp on Album · share image · GitHub SVG endpoint.
**Out:** leaderboards, AI generation, analytics beyond delivered/claimed, multi-tenancy, billing, credential standards work.

## Open questions
- Does the club have a LinkedIn Company Page? "Add to profile" needs a real issuer org; without one, the Postcard image is the fallback.
- Which club and which event is the first real run?
- Who takes it over when you graduate?

## Immediate next steps
1. Pick one upcoming event as the pilot and work backwards from its date.
2. Build the delivery path first — CSV to inbox — and run it for real once before touching Albums.
3. Register the club-owned domain and accounts now, not later.

## Route-outs
- **Skill:** `task-planning`
- **Why next:** the concept is settled and the scope is small; the remaining work is slicing, not framing. Full `bmad` phase routing (PRD, tech spec, architecture) is overkill at this size.
- **Pass forward:** the v1 scope boundary, the durability rule, the pilot event date as the milestone constraint.

## What not to do yet
- No stamp economy design — sets are enough.
- No self-host/multi-tenant work; just don't hardcode the college name.
- No credential-standard implementation. The embedded PDF *is* the verification story at this scale.
