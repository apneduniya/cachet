import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDb, type Database } from "../../db";
import { certificate, event, organization, participant, user } from "../../db/schema";
import { generateCertificatePdf } from "../pdf/generate";
import { getObjectStorage } from "../storage";
import { generateCertificatesBatch } from "./generate";
import { UnreadableCertificateError, verifyUploadedCertificate } from "./verifyUpload";

const hasDb = !!process.env.DATABASE_URL;
const describeIfDb = hasDb ? describe : describe.skip;

const ONE_PX_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);

describeIfDb("verifyUploadedCertificate (live Postgres + local storage)", () => {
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

  async function issueOneRealCertificate(name: string, email: string): Promise<Uint8Array> {
    await db.insert(participant).values({ eventId, name, email });
    await generateCertificatesBatch(db, eventId, 10);
    const [cert] = await db.select().from(certificate).where(sql`${certificate.eventId} = ${eventId}`);
    const storage = getObjectStorage();
    return await storage.getObject(cert.r2Key);
  }

  it("reports 'verified' when the embedded credential matches current records, and never echoes the DB email", async () => {
    const pdfBytes = await issueOneRealCertificate("Alice Fernandes", "alice@example.edu");

    const result = await verifyUploadedCertificate(db, pdfBytes);

    expect(result.match).toBe("verified");
    expect(result.mismatchedFields).toBeUndefined();
    expect(result.record).toMatchObject({
      participantName: "Alice Fernandes",
      eventName: "HackSprint 2026",
      organizationName: orgName,
      revoked: false,
    });
    // The DB's email must never be present on the response, even on a match --
    // this is a public, unauthenticated endpoint (see the /api/previews PII fix
    // this same pass). Only the credential's OWN embedded email (which the
    // uploader already had) is present, under `credential`, not `record`.
    expect(result.record).not.toHaveProperty("participantEmail");
    expect(result.credential.participantEmail).toBe("alice@example.edu");
  });

  it("reports 'mismatch' when a participant's name was corrected after the certificate was issued, without leaking the DB email", async () => {
    const pdfBytes = await issueOneRealCertificate("Alise Fernandes", "alice@example.edu"); // deliberate typo, corrected below

    await db.update(participant).set({ name: "Alice Fernandes" }).where(sql`${participant.eventId} = ${eventId}`);

    const result = await verifyUploadedCertificate(db, pdfBytes);

    expect(result.match).toBe("mismatch");
    expect(result.mismatchedFields).toEqual(["participantName"]);
    expect(result.record?.participantName).toBe("Alice Fernandes"); // current DB truth
    expect(result.credential.participantName).toBe("Alise Fernandes"); // what's embedded in the file
    expect(result.record).not.toHaveProperty("participantEmail");
  });

  it("still detects an email mismatch even though the DB email is never returned", async () => {
    const pdfBytes = await issueOneRealCertificate("Alice Fernandes", "alice@example.edu");

    await db.update(participant).set({ email: "alice.new@example.edu" }).where(sql`${participant.eventId} = ${eventId}`);

    const result = await verifyUploadedCertificate(db, pdfBytes);

    expect(result.match).toBe("mismatch");
    expect(result.mismatchedFields).toEqual(["participantEmail"]);
    expect(result.record).not.toHaveProperty("participantEmail");
  });

  it("does not flag issuedAt as a mismatch (two independent clock reads from the same generation run)", async () => {
    const pdfBytes = await issueOneRealCertificate("Alice Fernandes", "alice@example.edu");
    const result = await verifyUploadedCertificate(db, pdfBytes);
    expect(result.match).toBe("verified"); // would be "mismatch" if issuedAt were compared naively
  });

  it("flags a revoked certificate even when every field still matches", async () => {
    const pdfBytes = await issueOneRealCertificate("Alice Fernandes", "alice@example.edu");
    await db.update(certificate).set({ revokedAt: sql`now()` }).where(sql`${certificate.eventId} = ${eventId}`);

    const result = await verifyUploadedCertificate(db, pdfBytes);

    expect(result.match).toBe("verified");
    expect(result.record?.revoked).toBe(true);
  });

  it("reports 'not_found' for a certificate ID with no matching DB record", async () => {
    const { pdfBytes } = await generateCertificatePdf({
      templateImageBytes: ONE_PX_PNG,
      templateImageFormat: "png",
      pageWidthPt: 792,
      pageHeightPt: 612,
      fields: [{ key: "name", xPt: 100, yPt: 300, fontSizePt: 24, font: "Helvetica" }],
      values: { name: "Ghost Participant" },
      credential: {
        certId: "does-not-exist-in-db",
        eventId: "evt-does-not-exist",
        eventName: "Some Old Event",
        organizationName: "Some Org",
        participantName: "Ghost Participant",
        participantEmail: "ghost@example.edu",
        issuedAt: new Date().toISOString(),
      },
      verifyBaseUrl: "https://cachet.example/verify",
    });

    const result = await verifyUploadedCertificate(db, pdfBytes);

    expect(result.match).toBe("not_found");
    expect(result.record).toBeUndefined();
    expect(result.credential.participantName).toBe("Ghost Participant"); // still surfaced, just unverified
  });

  it("rejects a file with no readable credential data instead of crashing", async () => {
    await expect(verifyUploadedCertificate(db, new TextEncoder().encode("this is not a pdf"))).rejects.toThrow(
      UnreadableCertificateError
    );
  });

  it("rejects an empty byte array instead of crashing", async () => {
    await expect(verifyUploadedCertificate(db, new Uint8Array(0))).rejects.toThrow(UnreadableCertificateError);
  });
});
