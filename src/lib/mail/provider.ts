export interface OutboundEmail {
  to: { email: string; name?: string };
  subject: string;
  html: string;
  text?: string;
}

export interface SendResult {
  providerMessageId?: string;
}

/**
 * Thrown by a provider's send(). `retryable` drives the worker's backoff
 * logic (see lib/queue/worker.ts) — non-retryable errors (bad address,
 * account suspended) should move the delivery row straight to FAILED
 * instead of being retried into the ground.
 */
export class SendError extends Error {
  constructor(
    message: string,
    public readonly retryable: boolean,
    public readonly retryAfterSeconds?: number
  ) {
    super(message);
    this.name = "SendError";
  }
}

export interface MailProvider {
  name: string;
  /** Recipients per rolling 24h window. A conservative, documented number — see each adapter for its source. */
  dailyQuota: number;
  /** Max sustained sends per second. Conservative by design; the worker enforces this, the provider doesn't have to. */
  ratePerSec: number;
  send(email: OutboundEmail): Promise<SendResult>;
}
