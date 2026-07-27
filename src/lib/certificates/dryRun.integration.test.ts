import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb, type Database } from "../../db";
import { event, organization, participant, user } from "../../db/schema";
import { getObjectStorage } from "../storage";
import { generateDryRunSamples, invalidateDryRunApproval } from "./dryRun";

const hasDb = !!process.env.DATABASE_URL;
const describeIfDb = hasDb ? describe : describe.skip;

const ONE_PX_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);

describeIfDb("generateDryRunSamples / invalidateDryRunApproval (live Postgres + local storage)", () => {
  let db: Database;
  let eventId: string;
  let organizerId: string;

  beforeAll(() => {
    db = getDb();
    process.env.STORAGE_PROVIDER = "local";
    process.env.APP_BASE_URL = "https://cachet.example";
  });

  beforeEach(async () => {
    await db.execute(sql`TRUNCATE TABLE delivery, certificate, claim, stamp, participant, event, magic_token, "user", organization RESTART IDENTITY CASCADE`);

    const [org] = await db.insert(organization).values({ name: "Test Club", slug: `club-${Math.random()}` }).returning();
    const [organizer] = await db.insert(user).values({ email: `org-${Math.random()}@example.edu`, role: "organizer" }).returning();
    organizerId = organizer.id;

    const storage = getObjectStorage();
    const templateKey = `templates/test-${Math.random()}.png`;
    await storage.putObject(templateKey, ONE_PX_PNG, "image/png");

    const [evt] = await db
      .insert(event)
      .values({
        organizationId: org.id,
        createdByUserId: organizer.id,
        name: "HackSprint 2026",
        slug: `evt-${Math.random()}`,
        templateImageKey: templateKey,
        templatePageWidthPt: 792,
        templatePageHeightPt: 612,
        templateFields: [{ key: "name", xPt: 100, yPt: 300, fontSizePt: 24, font: "Helvetica" }],
      })
      .returning();
    eventId = evt.id;
  });

  afterEach(async () => {
    delete process.env.STORAGE_PROVIDER;
  });

  afterAll(async () => {
    await db.execute(sql`TRUNCATE TABLE delivery, certificate, claim, stamp, participant, event, magic_token, "user", organization RESTART IDENTITY CASCADE`);
  });

  it("refuses to run before any field has been placed on the template", async () => {
    await db.update(event).set({ templateFields: [] }).where(sql`${event.id} = ${eventId}`);
    await expect(generateDryRunSamples(db, eventId)).rejects.toThrow(/field/i);
  });

  it("sets lastDryRunAt on success, so approve-dry-run's gate has something to check", async () => {
    const [before] = await db.select().from(event).where(sql`${event.id} = ${eventId}`);
    expect(before.lastDryRunAt).toBeNull();

    await generateDryRunSamples(db, eventId);

    const [after] = await db.select().from(event).where(sql`${event.id} = ${eventId}`);
    expect(after.lastDryRunAt).not.toBeNull();
  });

  it("uses real participants (first 3 by id) when any exist, instead of synthetic samples", async () => {
    await db.insert(participant).values([
      { eventId, name: "Alice", email: "alice@example.edu" },
      { eventId, name: "Bob", email: "bob@example.edu" },
    ]);

    const result = await generateDryRunSamples(db, eventId);
    expect(result.previews.map((p) => p.participantName).sort()).toEqual(["Alice", "Bob"]);
    expect(result.skipped).toHaveLength(0);
  });

  it("skips an unencodable name instead of crashing the whole dry run, and still returns working previews for everyone else", async () => {
    // Regression test: verified live against the real UI -- with the naive
    // "just take the first 3 by id" approach, an unencodable name landing in
    // that sample crashed generateDryRunSamples entirely with an unhandled
    // UnencodableTextError, leaving the organizer with ZERO previews and no
    // way to ever reach approval for the whole event, not just a degraded
    // sample.
    // Inserted in two sequential statements with a real delay between them --
    // participant.id is a ULID, and multiple rows from one bulk insert can
    // get ULIDs from the same millisecond with no guaranteed relative order
    // (only the timestamp component sorts reliably). The test's whole point
    // depends on the unencodable name actually being selected first.
    await db.insert(participant).values({ eventId, name: "अनन्या शर्मा", email: "ananya@example.edu" }); // Devanagari -- unencodable in WinAnsi
    await new Promise((resolve) => setTimeout(resolve, 5));
    await db.insert(participant).values([
      { eventId, name: "Alice Fernandes", email: "alice@example.edu" },
      { eventId, name: "Bob Rao", email: "bob@example.edu" },
      { eventId, name: "Carol Diaz", email: "carol@example.edu" },
    ]);

    const result = await generateDryRunSamples(db, eventId);

    expect(result.previews).toHaveLength(3); // still gets a full sample by reaching past the skip
    expect(result.previews.map((p) => p.participantName).sort()).toEqual(["Alice Fernandes", "Bob Rao", "Carol Diaz"]);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0].name).toBe("अनन्या शर्मा");
    expect(result.skipped[0].reason).toMatch(/cannot render/i);
  });

  it("refuses to set lastDryRunAt when every candidate fails to render, so an empty review can never be approved", async () => {
    // Regression guard: approve-dry-run's gate only checks that lastDryRunAt
    // is non-null. If every one of the (up to CANDIDATE_POOL_SIZE) candidates
    // is unencodable, previews comes back empty -- lastDryRunAt must NOT get
    // set in that case, or the organizer could approve a dry run that never
    // showed them a single working sample.
    await db.insert(participant).values([
      { eventId, name: "अनन्या शर्मा", email: "ananya@example.edu" },
      { eventId, name: "प्रिया सिंह", email: "priya@example.edu" },
    ]);

    await expect(generateDryRunSamples(db, eventId)).rejects.toThrow(/failed to render/i);

    const [after] = await db.select().from(event).where(sql`${event.id} = ${eventId}`);
    expect(after.lastDryRunAt).toBeNull();
  });

  describe("invalidateDryRunApproval", () => {
    it("clears lastDryRunAt, dryRunApprovedAt, and dryRunApprovedByUserId together", async () => {
      await db
        .update(event)
        .set({ lastDryRunAt: sql`now()`, dryRunApprovedAt: sql`now()`, dryRunApprovedByUserId: organizerId })
        .where(sql`${event.id} = ${eventId}`);

      await invalidateDryRunApproval(db, eventId);

      const [after] = await db.select().from(event).where(sql`${event.id} = ${eventId}`);
      expect(after.lastDryRunAt).toBeNull();
      expect(after.dryRunApprovedAt).toBeNull();
      expect(after.dryRunApprovedByUserId).toBeNull();
    });

    it("is a no-op (not an error) when nothing was approved yet", async () => {
      await expect(invalidateDryRunApproval(db, eventId)).resolves.toBeUndefined();
    });
  });
});
