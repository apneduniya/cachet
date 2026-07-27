import type { DeliveryRepository, DeliveryRow, DeliveryStatus } from "./types";

/**
 * Test-only in-memory stand-in for the Postgres-backed repository. Mirrors
 * the same atomicity contract as the real `FOR UPDATE SKIP LOCKED`
 * implementation (claimBatch only ever returns QUEUED rows and flips them to
 * SENDING before returning) so worker.test.ts exercises real state-machine
 * behavior, not a mock of it.
 */
interface StoredRow extends DeliveryRow {
  claimedAt: number | null; // epoch ms, per the injectable clock below
}

export interface FakeDeliveryRepository extends DeliveryRepository {
  getStatus(deliveryId: string): DeliveryStatus;
  getAttempts(deliveryId: string): number;
  getLastError(deliveryId: string): string | undefined;
  advanceClockMs(ms: number): void;
}

export function createFakeDeliveryRepository(
  rows: DeliveryRow[],
  options: { now?: number } = {}
): FakeDeliveryRepository {
  const store = new Map<string, StoredRow>(rows.map((r) => [r.id, { ...r, claimedAt: null }]));
  const sentLog: { provider: string; sentAtMs: number }[] = [];
  const errors = new Map<string, string>();
  let clockMs = options.now ?? 0;

  return {
    // eventId-scoping is intentionally not simulated here (DeliveryRow has no raw eventId
    // to filter on) -- it's covered by postgresRepository.integration.test.ts against a
    // real database instead.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    async claimBatch(_workerId: string, limit: number, excludeIds: string[] = [], _eventId?: string): Promise<DeliveryRow[]> {
      const excluded = new Set(excludeIds);
      const claimed: DeliveryRow[] = [];
      for (const row of store.values()) {
        if (claimed.length >= limit) break;
        if (row.status !== "QUEUED") continue;
        if (excluded.has(row.id)) continue;
        row.status = "SENDING";
        row.claimedAt = clockMs;
        claimed.push({ ...row });
      }
      return claimed;
    },

    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    async markSent(deliveryId, provider, _providerMessageId) {
      const row = store.get(deliveryId);
      if (!row) throw new Error(`unknown delivery ${deliveryId}`);
      row.status = "SENT";
      row.claimedAt = null;
      sentLog.push({ provider, sentAtMs: clockMs });
    },

    async markFailed(deliveryId, error) {
      const row = store.get(deliveryId);
      if (!row) throw new Error(`unknown delivery ${deliveryId}`);
      row.status = "FAILED";
      row.claimedAt = null;
      errors.set(deliveryId, error);
    },

    async markRetryLater(deliveryId, error) {
      const row = store.get(deliveryId);
      if (!row) throw new Error(`unknown delivery ${deliveryId}`);
      row.status = "QUEUED";
      row.attempts += 1;
      row.claimedAt = null;
      errors.set(deliveryId, error);
    },

    async markBounced(deliveryId, error) {
      const row = store.get(deliveryId);
      if (!row) throw new Error(`unknown delivery ${deliveryId}`);
      row.status = "BOUNCED";
      row.claimedAt = null;
      errors.set(deliveryId, error);
    },

    async markReview(deliveryId, error) {
      const row = store.get(deliveryId);
      if (!row) throw new Error(`unknown delivery ${deliveryId}`);
      row.status = "REVIEW";
      row.claimedAt = null;
      errors.set(deliveryId, error);
    },

    async reviewStaleSending(staleAfterMs) {
      let swept = 0;
      for (const row of store.values()) {
        if (row.status === "SENDING" && row.claimedAt !== null && clockMs - row.claimedAt >= staleAfterMs) {
          row.status = "REVIEW";
          row.claimedAt = null;
          errors.set(row.id, "stranded in SENDING past the staleness window");
          swept++;
        }
      }
      return swept;
    },

    async countSentLast24h(provider) {
      const cutoff = clockMs - 24 * 60 * 60 * 1000;
      return sentLog.filter((s) => s.provider === provider && s.sentAtMs >= cutoff).length;
    },

    getStatus(deliveryId) {
      const row = store.get(deliveryId);
      if (!row) throw new Error(`unknown delivery ${deliveryId}`);
      return row.status;
    },

    getAttempts(deliveryId) {
      const row = store.get(deliveryId);
      if (!row) throw new Error(`unknown delivery ${deliveryId}`);
      return row.attempts;
    },

    getLastError(deliveryId) {
      return errors.get(deliveryId);
    },

    advanceClockMs(ms) {
      clockMs += ms;
    },
  };
}
