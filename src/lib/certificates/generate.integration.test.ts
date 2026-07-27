import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb, type Database } from "../../db";
import { certificate, delivery, event, organization, participant, user } from "../../db/schema";
import { extractCredentialFromPdf } from "../pdf/generate";
import { getObjectStorage } from "../storage";
import { generateCertificatesBatch } from "./generate";

const hasDb = !!process.env.DATABASE_URL;
const describeIfDb = hasDb ? describe : describe.skip;

const ONE_PX_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);

describeIfDb("generateCertificatesBatch (live Postgres + local storage)", () => {
  let db: Database;
  let eventId: string;
  let orgName: string;

  beforeAll(() => {
    db = getDb();
    process.env.STORAGE_PROVIDER = "local";
    process.env.APP_BASE_URL = "https://cachet.example";
  });

  beforeEach(async () => {
    await db.execute(sql`TRUNCATE TABLE delivery, certificate, claim, stamp, participant, event, magic_token, "user", organization RESTART IDENTITY CASCADE`);

    orgName = `Test Club ${Math.random()}`;
    const [org] = await db.insert(organization).values({ name: orgName, slug: `club-${Math.random()}` }).returning();
    const [organizer] = await db.insert(user).values({ email: `org-${Math.random()}@example.edu`, role: "organizer" }).returning();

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
        dryRunApprovedAt: sql`now()`,
        dryRunApprovedByUserId: organizer.id,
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

  it("refuses to generate before the dry run is approved", async () => {
    await db.update(event).set({ dryRunApprovedAt: null }).where(sql`${event.id} = ${eventId}`);
    await expect(generateCertificatesBatch(db, eventId, 10)).rejects.toThrow(/dry run/i);
  });

  it("generates a real, verifiable certificate PDF per participant and creates a QUEUED delivery row", async () => {
    await db.insert(participant).values({ eventId, name: "Alice Fernandes", email: "alice@example.edu" });

    const result = await generateCertificatesBatch(db, eventId, 10);
    expect(result.generated).toBe(1);
    expect(result.remaining).toBe(0);

    const [cert] = await db.select().from(certificate).where(sql`${certificate.eventId} = ${eventId}`);
    expect(cert).toBeDefined();

    const storage = getObjectStorage();
    const pdfBytes = await storage.getObject(cert.r2Key);
    const credential = await extractCredentialFromPdf(pdfBytes);
    expect(credential.participantName).toBe("Alice Fernandes");
    expect(credential.organizationName).toBe(orgName);
    expect(credential.certId).toBe(cert.id);

    const [deliveryRow] = await db.select().from(delivery).where(sql`${delivery.certificateId} = ${cert.id}`);
    expect(deliveryRow.status).toBe("QUEUED");
  });

  it("is idempotent: re-running after generating some certificates only generates the rest, never duplicates", async () => {
    await db.insert(participant).values([
      { eventId, name: "Alice", email: "alice@example.edu" },
      { eventId, name: "Bob", email: "bob@example.edu" },
      { eventId, name: "Carol", email: "carol@example.edu" },
    ]);

    const first = await generateCertificatesBatch(db, eventId, 2); // chunked -- only 2 of 3
    expect(first.generated).toBe(2);
    expect(first.remaining).toBe(1);

    const second = await generateCertificatesBatch(db, eventId, 2);
    expect(second.generated).toBe(1);
    expect(second.remaining).toBe(0);

    const certs = await db.select().from(certificate).where(sql`${certificate.eventId} = ${eventId}`);
    expect(certs).toHaveLength(3);
    expect(new Set(certs.map((c) => c.participantId)).size).toBe(3); // one each, never doubled up

    const third = await generateCertificatesBatch(db, eventId, 10);
    expect(third.generated).toBe(0); // nothing left to do -- structurally impossible to double-generate
  });

  it("never mixes up participants across a batch, even with several processed at once", async () => {
    const names = ["Zed Zephyr", "Ann Archer", "Mel Marsh", "Sam Sato"];
    await db.insert(participant).values(names.map((name, i) => ({ eventId, name, email: `p${i}@example.edu` })));

    await generateCertificatesBatch(db, eventId, 10);

    const certs = await db.select().from(certificate).where(sql`${certificate.eventId} = ${eventId}`);
    const storage = getObjectStorage();
    for (const cert of certs) {
      const [p] = await db.select().from(participant).where(sql`${participant.id} = ${cert.participantId}`);
      const credential = await extractCredentialFromPdf(await storage.getObject(cert.r2Key));
      expect(credential.participantName).toBe(p.name);
      expect(credential.participantEmail).toBe(p.email);
    }
  });

  it("skips a name pdf-lib's standard fonts can't render instead of crashing the whole batch, and still generates everyone else's", async () => {
    // Regression test: this exact scenario crashed generateCertificatesBatch
    // uncaught ("WinAnsi cannot encode..."), which would have permanently
    // blocked every participant queued after the unencodable name.
    await db.insert(participant).values([
      { eventId, name: "Alice Fernandes", email: "alice@example.edu" },
      { eventId, name: "अनन्या शर्मा", email: "ananya@example.edu" }, // Devanagari -- unencodable in WinAnsi
      { eventId, name: "Bob Rao", email: "bob@example.edu" },
    ]);

    const result = await generateCertificatesBatch(db, eventId, 10);

    expect(result.generated).toBe(2); // Alice and Bob succeeded
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0].name).toBe("अनन्या शर्मा");
    expect(result.skipped[0].reason).toMatch(/cannot render/i);

    const certs = await db.select().from(certificate).where(sql`${certificate.eventId} = ${eventId}`);
    expect(certs).toHaveLength(2);

    // The skip is now persisted (generationSkip table), so the skipped
    // participant is durably excluded from "pending" -- remaining correctly
    // reaches 0 instead of being stuck at 1 forever (the original bug: the
    // caller had to stop looping on generated=0, which also stranded every
    // OTHER pending participant queued behind a big enough cluster of these).
    expect(result.remaining).toBe(0);

    const rerun = await generateCertificatesBatch(db, eventId, 10);
    expect(rerun.generated).toBe(0);
    expect(rerun.remaining).toBe(0);
    // Not re-reported: the skip is already durably recorded, so this
    // participant is excluded from `pending` and never re-attempted. The
    // persisted record is surfaced elsewhere (the deliveries dashboard), not
    // by re-running generate.
    expect(rerun.skipped).toHaveLength(0);

    const skips = await db.execute(sql`SELECT * FROM generation_skip WHERE participant_id IN (SELECT id FROM participant WHERE name = ${"अनन्या शर्मा"})`);
    expect(skips.rows).toHaveLength(1);
  });

  it("never stalls participants queued behind a cluster of unencodable names larger than one chunk", async () => {
    // The actual reported bug: if an entire chunk (CHUNK_SIZE participants,
    // selected next-by-id) is unencodable, the old behavior returned
    // generated=0 for that chunk and the caller's own safety valve stopped
    // the whole run -- silently abandoning every participant after the
    // cluster, who had nothing wrong with them. Using a chunk size of 3 here
    // to keep the fixture small while still exercising "a full chunk, then
    // more work after it."
    const badNames = ["अनन्या शर्मा", "प्रिया सिंह", "राहुल गुप्ता"]; // 3 unencodable, matching the chunk size
    const goodNames = ["Zed Zephyr", "Ann Archer"];
    // Inserted in two sequential statements with a real delay between them --
    // participant.id is a ULID, and multiple rows from one bulk insert can
    // get ULIDs from the same millisecond with no guaranteed relative order
    // (only the timestamp component sorts reliably; the random suffix
    // within the same millisecond doesn't). The test's whole point depends
    // on the bad names actually being selected as the first chunk.
    await db.insert(participant).values(badNames.map((name, i) => ({ eventId, name, email: `bad${i}@example.edu` })));
    await new Promise((resolve) => setTimeout(resolve, 5));
    await db.insert(participant).values(goodNames.map((name, i) => ({ eventId, name, email: `good${i}@example.edu` })));

    const first = await generateCertificatesBatch(db, eventId, 3); // exactly one full chunk, all unencodable
    expect(first.generated).toBe(0);
    expect(first.skipped).toHaveLength(3);
    expect(first.remaining).toBe(2); // the 2 good participants are NOT stuck -- still correctly pending

    const second = await generateCertificatesBatch(db, eventId, 3);
    expect(second.generated).toBe(2); // reaches them on the very next call
    expect(second.remaining).toBe(0);

    const certifiedNames = (
      await db
        .select({ name: participant.name })
        .from(certificate)
        .innerJoin(participant, sql`${participant.id} = ${certificate.participantId}`)
        .where(sql`${certificate.eventId} = ${eventId}`)
    ).map((r) => r.name);
    expect(certifiedNames.sort()).toEqual([...goodNames].sort());
  });
});
