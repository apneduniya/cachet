---
name: live-test-cachet
description: >
  Run Cachet's exhaustive, browser-driven live test plan against a real
  running instance using the agent-browser CLI -- not just vitest. Use when
  asked to "live test", "QA", "test Cachet end to end", "dogfood Cachet",
  "run the comprehensive test", or to verify the app actually works rather
  than just that automated tests pass. The full scenario list, exact expected
  results, and known regression checks live in docs/live-testing.md -- this
  file is the runnable entry point, not a duplicate of that content.
allowed-tools: Bash Read Write Edit
metadata:
  type: testing
  scope: project
  created: 2026-07-26
---

# Live-test Cachet

Runs `docs/live-testing.md` end to end: environment setup, non-browser sanity checks, then every browser-driven scenario, using the `agent-browser` CLI (see its own skill — `agent-browser skills get core` — for command syntax).

**Source of truth for scenarios and expected results:** `docs/live-testing.md`. Read it in full before starting. Do not re-derive the test plan from memory or from this file's summary of it — this file exists to get you running safely, not to replace the plan.

## The one rule that overrides everything else here

**Never report a result you did not actually observe.**

- ✅ **PASS** only for a step you actually executed in this run and personally watched succeed.
- ⏭️ **NOT RUN** for anything skipped, blocked, or out of scope this time — do not infer a result from what the doc says *should* happen.
- ❌ **FAIL** the instant reality differs from the doc in any way, including wording. Quote the actual output.
- If something in `docs/live-testing.md` turns out to be wrong (a route moved, a message changed), say so explicitly and correct the doc — don't silently paper over the mismatch by reporting what the doc expected instead of what you saw.

This matters more than coverage. A shorter, completely honest report beats a longer one with any invented rows in it.

## Before you start: read these five things or you will waste your first hour

These came from real mistakes made building this exact plan. All five are explained in full in `docs/live-testing.md` §1 — this is just the "don't skip this" summary:

1. **Never touch a port or process you didn't start.** Check `lsof -i :<port>` first. If the user already has `next dev` running on this project, you cannot start a second `next dev` — Next.js 16's project lockfile blocks it even on a different port. Use `bun run build && bun run start -- -p <free port>` instead.
2. **Never run `kill`/`pkill` without the user's explicit go-ahead in the current conversation**, even on a process you started yourself.
3. **Use `bun`** for every command in this project. Not npm, not pnpm, not yarn.
4. **`.env.local` loads only at process boot.** Editing it does nothing to an already-running server — you need a fresh process (and, per rule 1, possibly a fresh port) for a config change to take effect.
5. **`DATABASE_URL=... bun run test` truncates every table.** Run the full automated suite once at the very start (§2 of the plan), before seeding anything for the manual walkthrough. Never run it again mid-walkthrough or your fixtures vanish.

## How to run this

1. Read `docs/live-testing.md` in full.
2. Follow its §1 (Environment setup) and §2 (non-browser sanity checks) exactly, in order.
3. Work through §3–§18 in order. Use real `agent-browser` commands (open, snapshot, click, fill, upload, eval) — don't simulate or describe what a browser *would* show; drive one for real.
4. Pay special attention to:
   - **§0's five regression checks** — run these every single time, they're the highest-signal items in the whole plan.
   - **Every row marked `[NEW]`** — these are scenarios the plan's author reasoned about from the code but never actually exercised live. Running them for the first time is exactly as valuable as regression-checking the known bugs.
5. If a step requires setup the plan didn't anticipate (e.g., a specific CSV shape, two events instead of one), build it — the plan tells you what property the setup needs, not always the exact fixture. State what you built.
6. If you find a real bug: **describe it precisely and stop there** — exact repro steps, exact observed output, which file/line looks responsible if you can tell. Do not silently patch it as part of a testing run unless the user's invocation of this skill explicitly also asked you to fix issues found. Testing and fixing are different jobs; conflating them makes the report harder to trust.
7. Produce the final report using the exact format in `docs/live-testing.md`'s "Reporting format" section.
8. Clean up after yourself within the rules above: if you started a server or a browser session for this run, say what you left running (port numbers, session names) so the user can close them, rather than trying to kill them yourself.

## Scope control

Default to the **full plan** (§3–§18, all ~90 scenarios) — that's what "comprehensive" means here and it's the point of this skill existing. If the user asks for a **quick** pass instead, run only: §0 (regressions), §2 (sanity checks), and one full golden-path walkthrough (create event → template → field → CSV → dry run → approve → generate → send → claim → verify → download+offline-extract). Say explicitly in the report which mode you ran.
