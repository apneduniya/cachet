import type { MailProvider, OutboundEmail, SendResult } from "../provider";
import { SendError } from "../provider";

/**
 * Verified against https://developers.brevo.com/docs/send-a-transactional-email
 * (fetched 2026-07-26): POST /v3/smtp/email, `api-key` header, body shape
 * {sender, to, subject, htmlContent}, success 201 -> {messageId}.
 * Error body shape {code, message}; retryable status codes per Brevo's own
 * SDK docs are 408/429/500/502/503/504, with Retry-After respected on 429.
 *
 * Free-tier quota (300/day, verified 2026-07-26) is the default; override via
 * MAIL_DAILY_QUOTA if the account is upgraded. ratePerSec is NOT a verified
 * Brevo limit — Brevo does not publish one for transactional email at this
 * writing — so this is a deliberately conservative default, not a fact.
 */

const BREVO_ENDPOINT = "https://api.brevo.com/v3/smtp/email";
const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504]);

export interface BrevoConfig {
  apiKey: string;
  fromEmail: string;
  fromName: string;
  dailyQuota?: number;
  ratePerSec?: number;
}

export function createBrevoProvider(config: BrevoConfig): MailProvider {
  return {
    name: "brevo",
    dailyQuota: config.dailyQuota ?? 300,
    ratePerSec: config.ratePerSec ?? 3, // conservative default, not a published Brevo limit
    async send(email: OutboundEmail): Promise<SendResult> {
      const res = await fetch(BREVO_ENDPOINT, {
        method: "POST",
        headers: {
          "api-key": config.apiKey,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          sender: { name: config.fromName, email: config.fromEmail },
          to: [{ email: email.to.email, name: email.to.name }],
          subject: email.subject,
          htmlContent: email.html,
          ...(email.text ? { textContent: email.text } : {}),
        }),
      });

      if (res.ok) {
        const body = (await res.json()) as { messageId?: string };
        return { providerMessageId: body.messageId };
      }

      const retryAfterHeader = res.headers.get("retry-after");
      const retryable = RETRYABLE_STATUS.has(res.status);
      let message = `Brevo send failed with HTTP ${res.status}`;
      try {
        const body = (await res.json()) as { code?: string; message?: string };
        if (body.message) message = `Brevo: ${body.message} (${body.code ?? res.status})`;
      } catch {
        // body wasn't JSON; keep the generic message
      }

      throw new SendError(message, retryable, retryAfterHeader ? Number(retryAfterHeader) : undefined);
    },
  };
}
