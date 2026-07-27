import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb, type Database } from "../../db";
import { event, organization, participant, user } from "../../db/schema";
import { upsertParticipants } from "./upsert";

const hasDb = !!process.env.DATABASE_URL;
const describeIfDb = hasDb ? describe : describe.skip;

describeIfDb("upsertParticipants (live Postgres)", () => {
  let db: Database;
  let eventId: string;

  beforeAll(() => {
    db = getDb();
  });

  beforeEach(async () => {
    await db.execute(sql`TRUNCATE TABLE certificate, claim, stamp, participant, event, magic_token, "user", organization RESTART IDENTITY CASCADE`);
    const [org] = await db.insert(organization).values({ name: "Test Club", slug: `club-${Math.random()}` }).returning();
    const [organizer] = await db.insert(user).values({ email: `org-${Math.random()}@example.edu`, role: "organizer" }).returning();
    const [evt] = await db
      .insert(event)
      .values({ organizationId: org.id, createdByUserId: organizer.id, name: "Test Event", slug: `evt-${Math.random()}` })
      .returning();
    eventId = evt.id;
  });

  afterAll(async () => {
    await db.execute(sql`TRUNCATE TABLE certificate, claim, stamp, participant, event, magic_token, "user", organization RESTART IDENTITY CASCADE`);
  });

  it("inserts new participants", async () => {
    const summary = await upsertParticipants(db, eventId, [
      { rowNumber: 1, name: "Alice", email: "alice@example.edu", normalizedEmail: "alice@example.edu" },
      { rowNumber: 2, name: "Bob", email: "bob@example.edu", normalizedEmail: "bob@example.edu" },
    ]);
    expect(summary).toEqual({ inserted: 2, updated: 0 });

    const rows = await db.select().from(participant).where(sql`${participant.eventId} = ${eventId}`);
    expect(rows).toHaveLength(2);
  });

  it("updates the name on a re-upload matched case-insensitively by email, without creating a duplicate", async () => {
    await upsertParticipants(db, eventId, [
      { rowNumber: 1, name: "Alice", email: "alice@example.edu", normalizedEmail: "alice@example.edu" },
    ]);

    const summary = await upsertParticipants(db, eventId, [
      { rowNumber: 1, name: "Alice A. Fernandes", email: "ALICE@example.edu", normalizedEmail: "alice@example.edu" },
    ]);
    expect(summary).toEqual({ inserted: 0, updated: 1 });

    const rows = await db.select().from(participant).where(sql`${participant.eventId} = ${eventId}`);
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe("Alice A. Fernandes");
  });

  it("scopes the upsert to the given event -- the same email in a different event is a separate participant", async () => {
    const [organizer] = await db.select().from(user).limit(1);
    const [org] = await db.select().from(organization).limit(1);
    const [otherEvent] = await db
      .insert(event)
      .values({ organizationId: org.id, createdByUserId: organizer.id, name: "Other Event", slug: `evt-other-${Math.random()}` })
      .returning();

    await upsertParticipants(db, eventId, [
      { rowNumber: 1, name: "Alice", email: "alice@example.edu", normalizedEmail: "alice@example.edu" },
    ]);
    await upsertParticipants(db, otherEvent.id, [
      { rowNumber: 1, name: "Alice", email: "alice@example.edu", normalizedEmail: "alice@example.edu" },
    ]);

    const all = await db.select().from(participant);
    expect(all).toHaveLength(2);
  });
});
