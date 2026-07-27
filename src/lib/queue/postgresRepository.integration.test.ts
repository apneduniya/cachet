import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb, type Database } from "../../db";
import { certificate, delivery, event, organization, participant, stamp, user } from "../../db/schema";
import { createPostgresDeliveryRepository } from "./postgresRepository";
import type { DeliveryRepository } from "./types";

/**
 * Runs only when DATABASE_URL points at a real Postgres. Exercises the
 * FOR UPDATE SKIP LOCKED claim path, the functional unique indexes, and the
 * staleness sweep against the actual database engine — the parts
 * fakeRepository.ts can only simulate.
 *
 * getDb()/createPostgresDeliveryRepository() are deliberately NOT called at
 * describe-body scope: vitest still executes a `.skip`'d describe's factory
 * function during collection (only its hooks/tests are skipped), so calling
 * getDb() there would throw even when DATABASE_URL is intentionally unset.
 */
const hasDb = !!process.env.DATABASE_URL;
const describeIfDb = hasDb ? describe : describe.skip;

describeIfDb("createPostgresDeliveryRepository (live Postgres)", () => {
  let db: Database;
  let repo: DeliveryRepository;

  beforeAll(() => {
    db = getDb();
    repo = createPostgresDeliveryRepository(db, "https://cachet.example");
  });

  async function seedOneDelivery(overrides: { participantEmail?: string } = {}) {
    const [org] = await db.insert(organization).values({ name: "Test Club", slug: `club-${Date.now()}-${Math.random()}` }).returning();
    const [organizer] = await db.insert(user).values({ email: `organizer-${Math.random()}@example.edu`, role: "organizer" }).returning();
    const [evt] = await db
      .insert(event)
      .values({ organizationId: org.id, createdByUserId: organizer.id, name: "HackSprint 2026", slug: `evt-${Date.now()}-${Math.random()}` })
      .returning();
    const [participantRow] = await db
      .insert(participant)
      .values({ eventId: evt.id, name: "Alice Fernandes", email: overrides.participantEmail ?? `alice-${Math.random()}@example.edu` })
      .returning();
    const [cert] = await db
      .insert(certificate)
      .values({ eventId: evt.id, participantId: participantRow.id, r2Key: "certs/alice.pdf" })
      .returning();
    const [deliveryRow] = await db.insert(delivery).values({ certificateId: cert.id }).returning();
    return { org, evt, participantRow, cert, deliveryRow };
  }

  beforeEach(async () => {
    // Truncate in FK-safe order between tests.
    await db.execute(sql`TRUNCATE TABLE delivery, certificate, claim, stamp, participant, event, magic_token, "user", organization RESTART IDENTITY CASCADE`);
  });

  afterAll(async () => {
    await db.execute(sql`TRUNCATE TABLE delivery, certificate, claim, stamp, participant, event, magic_token, "user", organization RESTART IDENTITY CASCADE`);
  });

  it("claims a QUEUED row, joins participant/event/org correctly, and marks it SENDING", async () => {
    const { deliveryRow, participantRow, evt, org } = await seedOneDelivery();

    const claimed = await repo.claimBatch("worker-1", 1);
    expect(claimed).toHaveLength(1);
    expect(claimed[0].id).toBe(deliveryRow.id);
    expect(claimed[0].participantEmail).toBe(participantRow.email);
    expect(claimed[0].eventName).toBe(evt.name);
    expect(claimed[0].organizationName).toBe(org.name);

    const [row] = await db.select().from(delivery).where(sql`${delivery.id} = ${deliveryRow.id}`);
    expect(row.status).toBe("SENDING");
    expect(row.claimedByWorkerId).toBe("worker-1");
    expect(row.claimedAt).not.toBeNull();
  });

  it("never claims the same row twice, even called back-to-back", async () => {
    await seedOneDelivery();
    const first = await repo.claimBatch("w1", 5);
    const second = await repo.claimBatch("w2", 5);
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(0);
  });

  it("claims oldest-queued rows first (FIFO), not an unspecified order", async () => {
    const first = await seedOneDelivery({ participantEmail: "first@example.edu" });
    // Backdate the second row's created_at so ordering is unambiguous regardless of insert speed.
    const second = await seedOneDelivery({ participantEmail: "second@example.edu" });
    await db.execute(sql`UPDATE delivery SET created_at = now() - interval '1 hour' WHERE id = ${first.deliveryRow.id}`);

    const claimed = await repo.claimBatch("w1", 1);
    expect(claimed[0].id).toBe(first.deliveryRow.id);
    expect(claimed[0].id).not.toBe(second.deliveryRow.id);
  });

  it("scopes claiming to one event when eventId is given, leaving other events' queues untouched", async () => {
    const inEventA = await seedOneDelivery({ participantEmail: "a@example.edu" });
    const inEventB = await seedOneDelivery({ participantEmail: "b@example.edu" });

    const claimed = await repo.claimBatch("w1", 10, [], inEventA.evt.id);
    expect(claimed).toHaveLength(1);
    expect(claimed[0].id).toBe(inEventA.deliveryRow.id);

    const [untouched] = await db.select().from(delivery).where(sql`${delivery.id} = ${inEventB.deliveryRow.id}`);
    expect(untouched.status).toBe("QUEUED");
  });

  it("respects excludeIds so a requeued row isn't immediately reclaimed in the same run", async () => {
    await seedOneDelivery();
    const claimed = await repo.claimBatch("w1", 5);
    await repo.markRetryLater(claimed[0].id, "transient failure");

    const reclaimed = await repo.claimBatch("w1", 5, [claimed[0].id]);
    expect(reclaimed).toHaveLength(0); // excluded even though it's QUEUED again

    const reclaimedWithoutExclusion = await repo.claimBatch("w2", 5);
    expect(reclaimedWithoutExclusion).toHaveLength(1); // a fresh worker run can pick it up
  });

  it("enforces the case-insensitive unique index on participant email per event", async () => {
    const { evt } = await seedOneDelivery({ participantEmail: "dup@example.edu" });
    await expect(
      db.insert(participant).values({ eventId: evt.id, name: "Someone Else", email: "DUP@example.edu" })
    ).rejects.toThrow();
  });

  it("sweeps a genuinely stale SENDING row into REVIEW using real DB timestamps", async () => {
    const { deliveryRow } = await seedOneDelivery();
    await repo.claimBatch("dead-worker", 1);

    // Backdate claimedAt directly -- simulates real elapsed time without sleeping the test.
    await db.execute(
      sql`UPDATE delivery SET claimed_at = now() - interval '20 minutes' WHERE id = ${deliveryRow.id}`
    );

    const swept = await repo.reviewStaleSending(15 * 60 * 1000);
    expect(swept).toBe(1);
    const [row] = await db.select().from(delivery).where(sql`${delivery.id} = ${deliveryRow.id}`);
    expect(row.status).toBe("REVIEW");
  });

  it("markSent records provider + messageId and counts toward the 24h quota window", async () => {
    const { deliveryRow } = await seedOneDelivery();
    await repo.claimBatch("w1", 1);
    await repo.markSent(deliveryRow.id, "brevo", "msg-123");

    const count = await repo.countSentLast24h("brevo");
    expect(count).toBe(1);
    expect(await repo.countSentLast24h("ses")).toBe(0);

    const [row] = await db.select().from(delivery).where(sql`${delivery.id} = ${deliveryRow.id}`);
    expect(row.status).toBe("SENT");
    expect(row.providerMessageId).toBe("msg-123");
    expect(row.claimedByWorkerId).toBeNull();
  });

  it("cascades delete correctly: deleting the event removes participant/certificate/delivery", async () => {
    const { evt, deliveryRow } = await seedOneDelivery();
    await db.delete(event).where(sql`${event.id} = ${evt.id}`);
    const remaining = await db.select().from(delivery).where(sql`${delivery.id} = ${deliveryRow.id}`);
    expect(remaining).toHaveLength(0);
  });

  it("enforces one stamp per (event, earned_role)", async () => {
    const { evt } = await seedOneDelivery();
    await db.insert(stamp).values({ eventId: evt.id, earnedRole: "winner", label: "Winner", imageKey: "stamps/winner.png" });
    await expect(
      db.insert(stamp).values({ eventId: evt.id, earnedRole: "winner", label: "Winner (dup)", imageKey: "stamps/winner2.png" })
    ).rejects.toThrow();
  });
});
