export type DeliveryStatus = "QUEUED" | "SENDING" | "SENT" | "FAILED" | "BOUNCED" | "REVIEW";

/**
 * Everything the worker needs to send one email, already joined by
 * participant_id / certificate_id on the DB side. The worker never
 * re-derives these from a list index — see the plan's "row misalignment"
 * failure mode. There is no array in this design for the worker to index
 * into in the first place.
 */
export interface DeliveryRow {
  id: string;
  certificateId: string;
  status: DeliveryStatus;
  attempts: number;
  participantId: string;
  participantName: string;
  participantEmail: string;
  eventName: string;
  organizationName: string;
  /**
   * NOT the claim link. A claim magic-token's raw value must never be
   * persisted (only its hash is stored, per lib/auth/magicToken.ts), so it
   * cannot live on this row — it has to be generated fresh at send time.
   * scripts/worker.ts's renderEmail callback creates it right before
   * rendering each email.
   */
  certificateDownloadUrl: string;
}

export interface DeliveryRepository {
  /**
   * Atomically claims up to `limit` QUEUED rows for this worker and marks
   * them SENDING with claimedByWorkerId/claimedAt, in one transaction. The
   * real (Postgres) implementation does this with
   * `SELECT ... FOR UPDATE SKIP LOCKED` so two concurrent workers can never
   * claim the same row.
   *
   * `excludeIds` must exclude rows this worker has already attempted THIS
   * run. Without it, a retryable failure (which requeues to QUEUED) could be
   * re-claimed and hammered again immediately in the same run instead of
   * waiting for the next scheduled run — see worker.ts.
   *
   * Claims oldest-queued-first (FIFO) and, when `eventId` is given, scopes
   * to that event only — the provider's daily quota is still shared and
   * account-wide (see countSentLast24h), so scoping just lets an organizer
   * choose which event's queue drains first when several are pending.
   */
  claimBatch(workerId: string, limit: number, excludeIds?: string[], eventId?: string): Promise<DeliveryRow[]>;
  markSent(deliveryId: string, provider: string, providerMessageId: string | undefined): Promise<void>;
  /** Terminal — not retried automatically. Used for non-retryable provider errors and exhausted retries. */
  markFailed(deliveryId: string, error: string): Promise<void>;
  /**
   * Back to QUEUED with attempts incremented, claim cleared, for a retryable
   * error. Retried on the NEXT worker run, not immediately in this one — the
   * worker's excludeIds mechanism enforces that, giving natural backoff via
   * run cadence instead of a tight in-process retry loop.
   */
  markRetryLater(deliveryId: string, error: string): Promise<void>;
  markBounced(deliveryId: string, error: string): Promise<void>;
  /** For genuinely uncertain outcomes (unexpected exceptions) — a human decides, we don't guess. */
  markReview(deliveryId: string, error: string): Promise<void>;
  /** Sweeps rows stuck in SENDING past staleAfterMs into REVIEW. Returns how many were swept. Never auto-retries. */
  reviewStaleSending(staleAfterMs: number): Promise<number>;
  /** Recipients this provider has SENT in the last 24h — the quota accounting basis. */
  countSentLast24h(provider: string): Promise<number>;
}
