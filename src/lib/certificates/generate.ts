import { eq, sql } from "drizzle-orm";
import { ulid } from "ulid";
import type { Database } from "../../db";
import { certificate, delivery, event, generationSkip, organization, participant } from "../../db/schema";
import { requireEnv } from "../env";
import { generateCertificatePdf, UnencodableTextError, type TemplateField } from "../pdf/generate";
import { inferTemplateFormat } from "../pdf/templateFormat";
import { getObjectStorage } from "../storage";

export interface GenerateBatchSummary {
  /** Successfully generated THIS call. */
  generated: number;
  /** Participants still actionable (no certificate, no permanent skip) after this call. Hits 0 when there's nothing left to attempt. */
  remaining: number;
  overflowWarnings: { participantId: string; field: string; usedSizePt: number; stillOverflowing: boolean }[];
  /**
   * Participants this call could NOT generate a certificate for (e.g. a name
   * with a script pdf-lib's standard fonts can't encode). Persisted to the
   * generationSkip table so they're durably excluded from `pending` on every
   * future call -- without that, a permanently-unencodable name would keep
   * being reselected first forever, and a cluster of ~CHUNK_SIZE of them
   * would silently stall every participant after them in id order.
   */
  skipped: { participantId: string; name: string; reason: string }[];
}

/** Thrown when the dry-run approval this call relied on has been invalidated (template/fields/participants changed) since the calling loop started. Distinguished from a generic failure so the client can report "N generated before this happened" instead of an ambiguous error. */
export class DryRunNotApprovedError extends Error {
  constructor() {
    super("Cannot generate: the dry run has not been approved for this event yet (or the approval was invalidated by a later change).");
  }
}

/**
 * Generates up to `limit` missing certificates for an event. Chunked rather
 * than "generate everything for this event in one call" so it stays well
 * under Vercel's function duration limits — the caller (an API route) loops
 * this until `remaining` is 0.
 *
 * Idempotent by participant_id: only participants with no certificate row
 * yet are selected, so re-running after a partial failure (timeout, crash)
 * never double-generates or skips anyone. Never touches array indices —
 * see the plan's "row misalignment" failure mode.
 */
export async function generateCertificatesBatch(db: Database, eventId: string, limit: number): Promise<GenerateBatchSummary> {
  const [evt] = await db.select().from(event).where(eq(event.id, eventId)).limit(1);
  if (!evt) throw new Error(`Event not found: ${eventId}`);
  if (!evt.dryRunApprovedAt) throw new DryRunNotApprovedError();
  if (!evt.templateImageKey || !evt.templatePageWidthPt || !evt.templatePageHeightPt) {
    throw new Error("Cannot generate: the certificate template is not fully configured yet.");
  }
  const fields = evt.templateFields as unknown as TemplateField[];
  if (fields.length === 0) {
    throw new Error("Cannot generate: no field has been placed on the template yet.");
  }

  const [org] = await db.select().from(organization).where(eq(organization.id, evt.organizationId)).limit(1);
  if (!org) throw new Error(`Organization not found for event ${eventId}`);

  const pending = await db
    .select({ id: participant.id, name: participant.name, email: participant.email })
    .from(participant)
    .leftJoin(certificate, eq(certificate.participantId, participant.id))
    .leftJoin(generationSkip, eq(generationSkip.participantId, participant.id))
    .where(sql`${participant.eventId} = ${eventId} AND ${certificate.id} IS NULL AND ${generationSkip.id} IS NULL`)
    .orderBy(participant.id)
    .limit(limit);

  if (pending.length === 0) {
    return { generated: 0, remaining: 0, overflowWarnings: [], skipped: [] };
  }

  const storage = getObjectStorage();
  const templateBytes = await storage.getObject(evt.templateImageKey);
  const templateFormat = inferTemplateFormat(evt.templateImageKey);
  const verifyBaseUrl = `${requireEnv("APP_BASE_URL")}/verify`;

  const overflowWarnings: GenerateBatchSummary["overflowWarnings"] = [];
  const skipped: GenerateBatchSummary["skipped"] = [];
  let generated = 0;

  for (const p of pending) {
    const certId = ulid();
    let pdfResult;
    try {
      pdfResult = await generateCertificatePdf({
        templateImageBytes: templateBytes,
        templateImageFormat: templateFormat,
        pageWidthPt: evt.templatePageWidthPt,
        pageHeightPt: evt.templatePageHeightPt,
        fields,
        values: { name: p.name },
        credential: {
          certId,
          eventId: evt.id,
          eventName: evt.name,
          organizationName: org.name,
          participantName: p.name,
          participantEmail: p.email,
          issuedAt: new Date().toISOString(),
        },
        verifyBaseUrl,
      });
    } catch (err) {
      if (err instanceof UnencodableTextError) {
        // Never crash the whole batch over one participant -- every name after
        // this one in `pending` would otherwise be permanently blocked. Persist
        // the skip so this participant is excluded from every future `pending`
        // selection too, not just this call's response.
        await db.insert(generationSkip).values({ participantId: p.id, reason: err.message }).onConflictDoNothing();
        skipped.push({ participantId: p.id, name: p.name, reason: err.message });
        continue;
      }
      throw err;
    }

    const { pdfBytes, overflows } = pdfResult;
    for (const o of overflows) {
      overflowWarnings.push({ participantId: p.id, field: o.key, usedSizePt: o.usedSizePt, stillOverflowing: o.stillOverflowing });
    }

    const r2Key = `certificates/${eventId}/${certId}.pdf`;
    await storage.putObject(r2Key, pdfBytes, "application/pdf");

    // Certificate + delivery row creation is NOT wrapped in one DB transaction
    // with the storage write above -- if the process dies between the R2 put
    // and the insert, the object is simply orphaned (harmless, cheap to
    // leave) rather than a row pointing at a missing object. onConflictDoNothing
    // makes a concurrent call racing on the same participant a harmless no-op
    // (the unique constraint on participantId would otherwise throw) instead of
    // a confusing spurious error surfaced to the organizer.
    const [insertedCert] = await db
      .insert(certificate)
      .values({ id: certId, eventId, participantId: p.id, r2Key })
      .onConflictDoNothing()
      .returning();
    if (!insertedCert) continue; // lost a race with a concurrent call already generating this participant
    await db.insert(delivery).values({ certificateId: certId }).onConflictDoNothing();
    generated++;
  }

  const remaining = await countPending(db, eventId);
  return { generated, remaining, overflowWarnings, skipped };
}

export async function countPending(db: Database, eventId: string): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(participant)
    .leftJoin(certificate, eq(certificate.participantId, participant.id))
    .leftJoin(generationSkip, eq(generationSkip.participantId, participant.id))
    .where(sql`${participant.eventId} = ${eventId} AND ${certificate.id} IS NULL AND ${generationSkip.id} IS NULL`);
  return row?.count ?? 0;
}
