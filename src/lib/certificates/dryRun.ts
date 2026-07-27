import { eq, sql } from "drizzle-orm";
import { ulid } from "ulid";
import type { Database } from "../../db";
import { event, organization, participant } from "../../db/schema";
import { requireEnv } from "../env";
import { generateCertificatePdf, UnencodableTextError, type TemplateField } from "../pdf/generate";
import { inferTemplateFormat } from "../pdf/templateFormat";
import { getObjectStorage } from "../storage";

const SAMPLE_NAMES = ["Sample Participant One", "Sample Participant Two", "Sample Participant Three"];
const TARGET_PREVIEW_COUNT = 3;
/** Wider than TARGET_PREVIEW_COUNT so a few early-by-id unencodable names don't leave the organizer with fewer than 3 working previews (or a hard crash, which this pool exists to avoid entirely). */
const CANDIDATE_POOL_SIZE = 15;

export interface DryRunPreview {
  previewId: string;
  participantName: string;
}

/**
 * Generates up to 3 sample certificates WITHOUT touching the participant or
 * certificate tables — these are previews only. Using real participant rows
 * here would make generateCertificatesBatch's "no certificate yet" check
 * skip them later, silently excluding real people from the actual send.
 * Stored under previews/ instead, served by a separate route, never
 * entering the delivery queue.
 *
 * Sets event.lastDryRunAt on success -- approve-dry-run requires this to be
 * set, and template/fields/participants routes clear it on any change, so an
 * organizer can never approve a preview that doesn't reflect current state.
 *
 * Skips (rather than crashes on) a candidate whose name pdf-lib can't
 * encode, trying the next one instead -- verified live: with the naive
 * "just take the first 3 by id" approach, an unencodable name landing in
 * that sample crashed the ENTIRE dry run with no previews at all, blocking
 * the organizer from ever reaching approval for the whole event. Returns
 * `skipped` for the same reason generateCertificatesBatch does: no silent
 * failures, even if 3 working previews still came out the other end.
 */
export async function generateDryRunSamples(
  db: Database,
  eventId: string
): Promise<{ previews: DryRunPreview[]; skipped: { name: string; reason: string }[] }> {
  const [evt] = await db.select().from(event).where(eq(event.id, eventId)).limit(1);
  if (!evt) throw new Error(`Event not found: ${eventId}`);
  if (!evt.templateImageKey || !evt.templatePageWidthPt || !evt.templatePageHeightPt) {
    throw new Error("Cannot run a dry run: the certificate template is not fully configured yet.");
  }
  const fields = evt.templateFields as unknown as TemplateField[];
  if (fields.length === 0) {
    throw new Error("Cannot run a dry run: no field has been placed on the template yet.");
  }

  const [org] = await db.select().from(organization).where(eq(organization.id, evt.organizationId)).limit(1);
  if (!org) throw new Error(`Organization not found for event ${eventId}`);

  const realParticipants = await db
    .select({ name: participant.name, email: participant.email })
    .from(participant)
    .where(eq(participant.eventId, eventId))
    .orderBy(participant.id)
    .limit(CANDIDATE_POOL_SIZE);

  const candidates =
    realParticipants.length > 0
      ? realParticipants
      : SAMPLE_NAMES.map((name) => ({ name, email: "preview@example.invalid" }));

  const storage = getObjectStorage();
  const templateBytes = await storage.getObject(evt.templateImageKey);
  const templateFormat = inferTemplateFormat(evt.templateImageKey);
  const verifyBaseUrl = `${requireEnv("APP_BASE_URL")}/verify`;

  const previews: DryRunPreview[] = [];
  const skipped: { name: string; reason: string }[] = [];

  for (const p of candidates) {
    if (previews.length >= TARGET_PREVIEW_COUNT) break;

    const previewId = ulid();
    let pdfBytes: Uint8Array;
    try {
      ({ pdfBytes } = await generateCertificatePdf({
        templateImageBytes: templateBytes,
        templateImageFormat: templateFormat,
        pageWidthPt: evt.templatePageWidthPt,
        pageHeightPt: evt.templatePageHeightPt,
        fields,
        values: { name: p.name },
        credential: {
          certId: `PREVIEW-${previewId}`,
          eventId: evt.id,
          eventName: evt.name,
          organizationName: org.name,
          participantName: p.name,
          participantEmail: p.email,
          issuedAt: new Date().toISOString(),
        },
        verifyBaseUrl,
      }));
    } catch (err) {
      if (err instanceof UnencodableTextError) {
        skipped.push({ name: p.name, reason: err.message });
        continue;
      }
      throw err;
    }

    await storage.putObject(`previews/${eventId}/${previewId}.pdf`, pdfBytes, "application/pdf");
    previews.push({ previewId, participantName: p.name });
  }

  if (previews.length === 0) {
    // Every candidate we tried failed to render -- do NOT set lastDryRunAt here.
    // approve-dry-run's gate only checks that lastDryRunAt is non-null, not that
    // there's anything in it worth approving; setting it unconditionally would
    // let an organizer approve a review that never showed them a single sample.
    throw new Error(
      "Every candidate participant's name failed to render for a preview. Fix the names in your CSV (or check the template) and try again."
    );
  }

  await db.update(event).set({ lastDryRunAt: sql`now()` }).where(eq(event.id, eventId));

  return { previews, skipped };
}

/**
 * Called by every route that changes the template image, field placement,
 * or participant list -- invalidates a prior dry-run review so a stale
 * `dryRunApprovedAt` can never survive a change to what it was reviewing.
 * Previously duplicated inline at each of those three call sites; centralized
 * so the invalidation rule is testable in one place instead of three.
 */
export async function invalidateDryRunApproval(db: Database, eventId: string): Promise<void> {
  await db
    .update(event)
    .set({ lastDryRunAt: null, dryRunApprovedAt: null, dryRunApprovedByUserId: null })
    .where(eq(event.id, eventId));
}
