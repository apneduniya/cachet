#!/usr/bin/env bun
/**
 * The primary delivery mechanism (see the plan): triggered by GitHub Actions'
 * `workflow_dispatch`, with this same script as the local CLI fallback --
 * `bun run send [--event <id>]` (same code path, not a separate mock).
 *
 * Runs ONE bounded pass and exits. Every stop reason from runWorkerBatch is
 * a clean, resumable stop -- re-running this script is always safe.
 */
import dotenv from "dotenv";
import { getDb } from "../src/db";
import { createClaimToken } from "../src/lib/claims/service";
import { CertificateDeliveredEmail } from "../src/emails/CertificateDeliveredEmail";
import { requireEnv } from "../src/lib/env";
import { getMailProviderFromEnv } from "../src/lib/mail";
import { renderEmail as renderEmailComponent } from "../src/lib/mail/render";
import { createPostgresDeliveryRepository } from "../src/lib/queue/postgresRepository";
import { runWorkerBatch } from "../src/lib/queue/worker";

// Precedence must be: shell env > .env.local > .env (matches Next.js's own
// convention). dotenv's `override` flag is all-or-nothing per call, so it
// can't express that 3-way ordering directly -- loading .env.local with
// override:true would also stomp on anything the shell already set. Snapshot
// what the shell provided before loading either file, then restore it
// afterward, so a shell-level override (e.g. a different DATABASE_URL for
// local testing) always wins over both files.
const shellEnv = { ...process.env };
dotenv.config({ path: ".env" });
dotenv.config({ path: ".env.local", override: true });
Object.assign(process.env, shellEnv);

function parseEventIdArg(): string | undefined {
  const args = process.argv.slice(2);
  const index = args.indexOf("--event");
  return index !== -1 ? args[index + 1] : undefined;
}

async function main() {
  const eventId = parseEventIdArg();
  const appBaseUrl = requireEnv("APP_BASE_URL");
  const workerId = process.env.GITHUB_RUN_ID ? `gh-actions-${process.env.GITHUB_RUN_ID}` : `local-${process.pid}`;

  const db = getDb();
  const repo = createPostgresDeliveryRepository(db, appBaseUrl);
  const provider = getMailProviderFromEnv();

  console.log(`[worker] starting run ${workerId} on provider "${provider.name}"${eventId ? ` (event ${eventId})` : ""}`);

  const result = await runWorkerBatch({
    workerId,
    provider,
    repo,
    eventId,
    renderEmail: async (row) => {
      const claimToken = await createClaimToken(row.participantEmail);
      const claimUrl = `${appBaseUrl}/api/claim/verify?token=${claimToken}`;
      const { html, text } = await renderEmailComponent(
        CertificateDeliveredEmail({
          participantName: row.participantName,
          eventName: row.eventName,
          organizationName: row.organizationName,
          claimUrl,
          certificateDownloadUrl: row.certificateDownloadUrl,
        })
      );
      return { subject: `Your certificate for ${row.eventName}`, html, text };
    },
  });

  console.log(`[worker] done:`, result);
  if (result.review > 0) {
    console.warn(`[worker] ${result.review} row(s) need manual review -- check the delivery dashboard.`);
  }
}

main().catch((err) => {
  console.error("[worker] fatal error:", err);
  process.exit(1);
});
