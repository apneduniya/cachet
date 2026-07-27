import type { MailProvider } from "../mail/provider";
import { SendError } from "../mail/provider";
import type { DeliveryRepository, DeliveryRow } from "./types";

export interface RenderedEmail {
  subject: string;
  html: string;
  text?: string;
}

export interface WorkerRunOptions {
  workerId: string;
  provider: MailProvider;
  repo: DeliveryRepository;
  renderEmail: (row: DeliveryRow) => Promise<RenderedEmail>;
  /** Retryable errors become FAILED (not retried forever) once a row has been attempted this many times. */
  maxAttempts?: number;
  /** How long a row can sit in SENDING before it's presumed stranded and swept to REVIEW. */
  staleSendingMs?: number;
  /** Injectable for tests — never actually sleep in a unit test. */
  sleep?: (ms: number) => Promise<void>;
  /** Upper bound on how many rows a single run will attempt, independent of quota. */
  maxBatchSize?: number;
  /** Restrict this run to one event's queue. Quota is still account-wide either way. */
  eventId?: string;
}

export type WorkerStopReason = "quota_exhausted" | "batch_empty" | "rate_limited" | "batch_size_reached";

export interface WorkerRunResult {
  sent: number;
  failed: number;
  bounced: number;
  retriedLater: number;
  review: number;
  staleSwept: number;
  stopReason: WorkerStopReason;
}

const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_STALE_SENDING_MS = 15 * 60 * 1000; // 15 minutes
const DEFAULT_MAX_BATCH_SIZE = 500;

/**
 * Runs one worker pass: sweep stranded SENDING rows, then send until the
 * provider's daily quota, the batch size cap, or a rate-limit signal stops
 * it. Designed to be called repeatedly (GitHub Actions workflow_dispatch, or
 * the local `pnpm send` fallback) — every stop reason here is a clean,
 * resumable stop, not a crash.
 */
export async function runWorkerBatch(options: WorkerRunOptions): Promise<WorkerRunResult> {
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const staleSendingMs = options.staleSendingMs ?? DEFAULT_STALE_SENDING_MS;
  const maxBatchSize = options.maxBatchSize ?? DEFAULT_MAX_BATCH_SIZE;
  const sleep = options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const delayBetweenSendsMs = options.provider.ratePerSec > 0 ? Math.ceil(1000 / options.provider.ratePerSec) : 0;

  const staleSwept = await options.repo.reviewStaleSending(staleSendingMs);

  const alreadySentToday = await options.repo.countSentLast24h(options.provider.name);
  const remainingQuota = options.provider.dailyQuota - alreadySentToday;

  const result: WorkerRunResult = {
    sent: 0,
    failed: 0,
    bounced: 0,
    retriedLater: 0,
    review: 0,
    staleSwept,
    stopReason: "batch_empty",
  };

  if (remainingQuota <= 0) {
    result.stopReason = "quota_exhausted";
    return result;
  }

  const limitedByQuota = remainingQuota <= maxBatchSize;
  const claimLimit = Math.min(remainingQuota, maxBatchSize);

  // Claimed ONE ROW AT A TIME rather than as one upfront batch. Claiming a
  // batch of N and then stopping early (e.g. on a rate-limit signal) would
  // otherwise strand the unprocessed rows in SENDING — claimed, but never
  // attempted, never released. One-at-a-time means nothing is ever
  // claimed-but-abandoned: a row is SENDING only for the instant it's
  // actually being sent.
  const attemptedIds: string[] = [];
  let attempted = 0;
  for (; attempted < claimLimit; attempted++) {
    if (attempted > 0 && delayBetweenSendsMs > 0) await sleep(delayBetweenSendsMs);

    const [row] = await options.repo.claimBatch(options.workerId, 1, attemptedIds, options.eventId);
    if (!row) break;
    attemptedIds.push(row.id);

    try {
      const email = await options.renderEmail(row);
      const sendResult = await options.provider.send({
        to: { email: row.participantEmail, name: row.participantName },
        subject: email.subject,
        html: email.html,
        text: email.text,
      });
      await options.repo.markSent(row.id, options.provider.name, sendResult.providerMessageId);
      result.sent++;
    } catch (err) {
      if (err instanceof SendError) {
        if (!err.retryable) {
          await options.repo.markFailed(row.id, err.message);
          result.failed++;
        } else if (row.attempts + 1 >= maxAttempts) {
          await options.repo.markFailed(row.id, `Exceeded ${maxAttempts} attempts: ${err.message}`);
          result.failed++;
        } else {
          await options.repo.markRetryLater(row.id, err.message);
          result.retriedLater++;
        }

        // A rate-limit signal means "stop hammering now", not "keep going and hope" —
        // the remaining QUEUED rows wait for the next scheduled run.
        if (err.retryAfterSeconds !== undefined) {
          result.stopReason = "rate_limited";
          return result;
        }
      } else {
        // Genuinely unexpected — don't guess whether it's retryable. A human decides.
        const message = err instanceof Error ? err.message : String(err);
        await options.repo.markReview(row.id, message);
        result.review++;
      }
    }
  }

  if (attempted >= claimLimit) {
    result.stopReason = limitedByQuota ? "quota_exhausted" : "batch_size_reached";
  } else {
    result.stopReason = "batch_empty";
  }
  return result;
}
