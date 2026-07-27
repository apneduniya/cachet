import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ulid } from "ulid";
import type { MailProvider, OutboundEmail, SendResult } from "../provider";

/**
 * Local-dev provider: writes every "sent" email to disk instead of calling a
 * real API. Lets the whole pipeline — including the worker's quota and
 * rate-limit logic — run and be tested without a Brevo or AWS account.
 * Never select this in production: gate it behind MAIL_PROVIDER=dev.
 */
export interface DevMailProviderOptions {
  outDir?: string;
  dailyQuota?: number;
  ratePerSec?: number;
}

export function createDevProvider(options: DevMailProviderOptions = {}): MailProvider {
  const outDir = options.outDir ?? join(process.cwd(), ".local", "emails");

  return {
    name: "dev",
    dailyQuota: options.dailyQuota ?? 100_000,
    ratePerSec: options.ratePerSec ?? 1000,
    async send(email: OutboundEmail): Promise<SendResult> {
      await mkdir(outDir, { recursive: true });
      const id = ulid();
      const record = {
        id,
        sentAt: new Date().toISOString(),
        to: email.to,
        subject: email.subject,
        text: email.text ?? null,
      };
      await writeFile(join(outDir, `${id}.json`), JSON.stringify(record, null, 2), "utf8");
      await writeFile(join(outDir, `${id}.html`), email.html, "utf8");
      return { providerMessageId: `dev-${id}` };
    },
  };
}
