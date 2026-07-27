import { eq } from "drizzle-orm";
import { NextResponse, type NextRequest } from "next/server";
import { ulid } from "ulid";
import { getDb } from "../../../../../db";
import { event } from "../../../../../db/schema";
import { withOrganizerSession } from "../../../../../lib/auth/requireOrganizer";
import { convertImageToPng, looksLikeHeic } from "../../../../../lib/pdf/imageConversion";
import { pxToPt } from "../../../../../lib/pdf/imageDimensions";
import { getObjectStorage } from "../../../../../lib/storage";

const MAX_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB -- comfortably above any real certificate template

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withOrganizerSession(async () => {
    const { id: eventId } = await params;
    const db = getDb();
    const [evt] = await db.select().from(event).where(eq(event.id, eventId)).limit(1);
    if (!evt) return NextResponse.json({ error: "Event not found" }, { status: 404 });

    const formData = await request.formData();
    const file = formData.get("image");
    if (!(file instanceof File)) return NextResponse.json({ error: "Missing image file" }, { status: 400 });
    if (file.size > MAX_IMAGE_BYTES) {
      return NextResponse.json({ error: `Image is too large (max ${MAX_IMAGE_BYTES / 1024 / 1024} MB).` }, { status: 413 });
    }

    const bytes = new Uint8Array(await file.arrayBuffer());

    // Checked before attempting conversion: sharp's HEIF support is AVIF-only
    // (verified against sharp.format.heif), so a real iPhone HEIC photo would
    // otherwise fail with sharp's generic "unsupported image format" error.
    if (looksLikeHeic(bytes)) {
      return NextResponse.json(
        {
          error:
            "HEIC/HEIF photos (the iPhone camera default) aren't supported. Export or save it as PNG or JPEG first, then upload that.",
        },
        { status: 400 }
      );
    }

    let converted;
    try {
      converted = await convertImageToPng(bytes);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      return NextResponse.json({ error: `Couldn't read this as an image: ${detail}` }, { status: 400 });
    }

    // Normalized to PNG regardless of what was uploaded -- pdf-lib can only
    // embed PNG or JPEG (verified: no generic embedImage in its API), and
    // converting everything to one format removes the need for every
    // downstream reader to guess the format from the file extension.
    //
    // Versioned per upload (not a fixed `template.png` key) so two overlapping
    // uploads can never leave storage bytes and DB-recorded dimensions from two
    // different source images -- each upload's key, bytes, and dimensions are
    // written together and nothing else ever touches that specific key.
    const key = `templates/${eventId}/${ulid()}.png`;
    await getObjectStorage().putObject(key, converted.pngBytes, "image/png");

    const [updated] = await db
      .update(event)
      .set({
        templateImageKey: key,
        templatePageWidthPt: Math.round(pxToPt(converted.widthPx)),
        templatePageHeightPt: Math.round(pxToPt(converted.heightPx)),
        // A new template invalidates any prior dry-run review -- nobody has
        // seen this image on the certificate yet.
        lastDryRunAt: null,
        dryRunApprovedAt: null,
        dryRunApprovedByUserId: null,
      })
      .where(eq(event.id, eventId))
      .returning();

    return NextResponse.json({ event: updated, widthPx: converted.widthPx, heightPx: converted.heightPx });
  });
}
