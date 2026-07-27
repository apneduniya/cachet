import { and, eq, gte, inArray, notInArray, sql } from "drizzle-orm";
import type { Database } from "../../db";
import { certificate, delivery, event, organization, participant } from "../../db/schema";
import type { DeliveryRepository, DeliveryRow } from "./types";

/**
 * Real (Postgres/Neon) implementation. Not runnable in this environment
 * (no live database here) — verified against drizzle-orm's actual
 * `.for("update", { skipLocked: true })` API and transaction/execute
 * signatures in node_modules, but exercise it against a real database
 * (docker compose up, then `pnpm db:migrate`) before trusting it in
 * production. worker.test.ts covers the state-machine logic this delegates
 * to against an in-memory fake that mirrors the same contract.
 */
export function createPostgresDeliveryRepository(db: Database, appBaseUrl: string): DeliveryRepository {
  return {
    async claimBatch(workerId, limit, excludeIds = [], eventId) {
      return db.transaction(async (tx) => {
        const lockableQuery = tx
          .select({ id: delivery.id })
          .from(delivery)
          .$dynamic();

        const withEventFilter = eventId
          ? lockableQuery.innerJoin(certificate, eq(certificate.id, delivery.certificateId))
          : lockableQuery;

        const lockable = await withEventFilter
          .where(
            and(
              eq(delivery.status, "QUEUED"),
              excludeIds.length > 0 ? notInArray(delivery.id, excludeIds) : undefined,
              eventId ? eq(certificate.eventId, eventId) : undefined
            )
          )
          .orderBy(delivery.createdAt) // FIFO -- oldest-queued sends first
          .limit(limit)
          .for("update", { skipLocked: true });

        if (lockable.length === 0) return [];
        const ids = lockable.map((row) => row.id);

        await tx
          .update(delivery)
          .set({ status: "SENDING", claimedByWorkerId: workerId, claimedAt: sql`now()` })
          .where(inArray(delivery.id, ids));

        const rows = await tx
          .select({
            id: delivery.id,
            certificateId: delivery.certificateId,
            status: delivery.status,
            attempts: delivery.attempts,
            participantId: participant.id,
            participantName: participant.name,
            participantEmail: participant.email,
            eventName: event.name,
            organizationName: organization.name,
          })
          .from(delivery)
          .innerJoin(certificate, eq(certificate.id, delivery.certificateId))
          .innerJoin(participant, eq(participant.id, certificate.participantId))
          .innerJoin(event, eq(event.id, certificate.eventId))
          .innerJoin(organization, eq(organization.id, event.organizationId))
          .where(inArray(delivery.id, ids));

        // Row order from the second SELECT isn't guaranteed to match `ids` --
        // build the result explicitly keyed by id rather than assuming order.
        const byId = new Map(rows.map((r) => [r.id, r]));
        return ids
          .map((id) => byId.get(id))
          .filter((r): r is (typeof rows)[number] => r !== undefined)
          .map(
            (r): DeliveryRow => ({
              ...r,
              certificateDownloadUrl: `${appBaseUrl}/api/certificates/${r.certificateId}/download`,
            })
          );
      });
    },

    async markSent(deliveryId, provider, providerMessageId) {
      await db
        .update(delivery)
        .set({ status: "SENT", provider, providerMessageId, sentAt: sql`now()`, claimedByWorkerId: null, claimedAt: null })
        .where(eq(delivery.id, deliveryId));
    },

    async markFailed(deliveryId, error) {
      await db
        .update(delivery)
        .set({ status: "FAILED", lastError: error, claimedByWorkerId: null, claimedAt: null })
        .where(eq(delivery.id, deliveryId));
    },

    async markRetryLater(deliveryId, error) {
      await db
        .update(delivery)
        .set({
          status: "QUEUED",
          attempts: sql`${delivery.attempts} + 1`,
          lastError: error,
          claimedByWorkerId: null,
          claimedAt: null,
        })
        .where(eq(delivery.id, deliveryId));
    },

    async markBounced(deliveryId, error) {
      await db
        .update(delivery)
        .set({ status: "BOUNCED", lastError: error, claimedByWorkerId: null, claimedAt: null })
        .where(eq(delivery.id, deliveryId));
    },

    async markReview(deliveryId, error) {
      await db
        .update(delivery)
        .set({ status: "REVIEW", lastError: error, claimedByWorkerId: null, claimedAt: null })
        .where(eq(delivery.id, deliveryId));
    },

    async reviewStaleSending(staleAfterMs) {
      const cutoff = new Date(Date.now() - staleAfterMs);
      const result = await db
        .update(delivery)
        .set({ status: "REVIEW", lastError: "stranded in SENDING past the staleness window", claimedByWorkerId: null, claimedAt: null })
        .where(and(eq(delivery.status, "SENDING"), sql`${delivery.claimedAt} < ${cutoff}`))
        .returning({ id: delivery.id });
      return result.length;
    },

    async countSentLast24h(provider) {
      const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const rows = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(delivery)
        .where(and(eq(delivery.status, "SENT"), eq(delivery.provider, provider), gte(delivery.sentAt, cutoff)));
      return rows[0]?.count ?? 0;
    },
  };
}
