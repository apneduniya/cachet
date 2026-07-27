import { requireEnv } from "../env";
import type { MailProvider } from "./provider";
import { createBrevoProvider } from "./providers/brevo";
import { createDevProvider } from "./providers/dev";
import { createSesProvider } from "./providers/ses";

export type { MailProvider, OutboundEmail, SendResult } from "./provider";
export { SendError } from "./provider";

/**
 * Provider selection lives here, in one place, so a quota problem is a config
 * change (MAIL_PROVIDER=ses) rather than a code change. See the plan's
 * "decision that unblocks email" — Brevo is the shipped default.
 */
export function getMailProviderFromEnv(env: NodeJS.ProcessEnv = process.env): MailProvider {
  const selected = env.MAIL_PROVIDER ?? (env.NODE_ENV === "production" ? undefined : "dev");

  switch (selected) {
    case "dev":
      return createDevProvider();

    case "brevo": {
      const apiKey = requireEnv("BREVO_API_KEY", env);
      const fromEmail = requireEnv("MAIL_FROM_EMAIL", env);
      const fromName = requireEnv("MAIL_FROM_NAME", env);
      return createBrevoProvider({
        apiKey,
        fromEmail,
        fromName,
        dailyQuota: env.MAIL_DAILY_QUOTA ? Number(env.MAIL_DAILY_QUOTA) : undefined,
        ratePerSec: env.MAIL_RATE_PER_SEC ? Number(env.MAIL_RATE_PER_SEC) : undefined,
      });
    }

    case "ses": {
      const region = requireEnv("AWS_REGION", env);
      const fromEmail = requireEnv("MAIL_FROM_EMAIL", env);
      const fromName = requireEnv("MAIL_FROM_NAME", env);
      return createSesProvider({
        region,
        fromEmail,
        fromName,
        sandbox: env.SES_SANDBOX !== "false", // sandbox by default until production access is confirmed granted
        dailyQuota: env.MAIL_DAILY_QUOTA ? Number(env.MAIL_DAILY_QUOTA) : undefined,
        ratePerSec: env.MAIL_RATE_PER_SEC ? Number(env.MAIL_RATE_PER_SEC) : undefined,
      });
    }

    default:
      throw new Error(
        `MAIL_PROVIDER must be set to "brevo", "ses", or "dev" in production (got: ${String(selected)}).`
      );
  }
}
