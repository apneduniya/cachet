import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";
import type { MailProvider, OutboundEmail, SendResult } from "../provider";
import { SendError } from "../provider";

/**
 * Verified against https://docs.aws.amazon.com/ses/latest/APIReference-V2/API_SendEmail.html
 * (fetched 2026-07-26): success response {MessageId}. Retryable exception is
 * TooManyRequestsException (429); AccountSuspendedException,
 * SendingPausedException, MessageRejected, MailFromDomainNotVerifiedException
 * and BadRequestException are not retryable — retrying those just re-fails.
 *
 * Sandbox: 200/day @ 1/s, verified recipients only.
 * Production: 50,000/day @ 14/s (both verified 2026-07-26; production access
 * must be requested and can take ~24h or be denied).
 *
 * `sandbox: true` (default) keeps the conservative sandbox numbers so nobody
 * accidentally configures this against an unapproved account and silently
 * overruns it. Flip to false only after production access is granted.
 */

const RETRYABLE_EXCEPTIONS = new Set(["TooManyRequestsException"]);

export interface SesConfig {
  region: string;
  fromEmail: string;
  fromName: string;
  sandbox?: boolean;
  dailyQuota?: number;
  ratePerSec?: number;
}

export function createSesProvider(config: SesConfig): MailProvider {
  const sandbox = config.sandbox ?? true;
  const client = new SESv2Client({ region: config.region });

  return {
    name: "ses",
    dailyQuota: config.dailyQuota ?? (sandbox ? 200 : 50_000),
    ratePerSec: config.ratePerSec ?? (sandbox ? 1 : 14),
    async send(email: OutboundEmail): Promise<SendResult> {
      try {
        const result = await client.send(
          new SendEmailCommand({
            FromEmailAddress: `${config.fromName} <${config.fromEmail}>`,
            Destination: { ToAddresses: [email.to.email] },
            Content: {
              Simple: {
                Subject: { Data: email.subject, Charset: "UTF-8" },
                Body: {
                  Html: { Data: email.html, Charset: "UTF-8" },
                  ...(email.text ? { Text: { Data: email.text, Charset: "UTF-8" } } : {}),
                },
              },
            },
          })
        );
        return { providerMessageId: result.MessageId };
      } catch (err) {
        const name = err instanceof Error ? err.name : "UnknownError";
        const message = err instanceof Error ? err.message : String(err);
        throw new SendError(`SES send failed: ${name}: ${message}`, RETRYABLE_EXCEPTIONS.has(name));
      }
    },
  };
}
