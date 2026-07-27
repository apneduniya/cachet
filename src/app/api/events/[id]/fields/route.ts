import { eq } from "drizzle-orm";
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "../../../../../db";
import { event } from "../../../../../db/schema";
import { withOrgMembership } from "../../../../../lib/auth/requireMembership";
import { domFontSizeToPdf, domLengthToPdf, domToPdf } from "../../../../../lib/pdf/coordinates";
import { isStandardFont } from "../../../../../lib/pdf/fonts";
import type { TemplateField } from "../../../../../lib/pdf/generate";

interface DomFieldInput {
  key: string;
  xPx: number;
  yPx: number;
  fontSizePx: number;
  font: string;
  color?: { r: number; g: number; b: number };
  maxWidthPx?: number;
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id: eventId } = await params;
  return withOrgMembership(eventId, "organizer", async () => {
    const db = getDb();
    // withOrgMembership already confirmed this event exists and belongs to
    // the caller's org -- this lookup is for the actual page dimensions, not
    // an existence check.
    const [evt] = await db.select().from(event).where(eq(event.id, eventId)).limit(1);
    if (!evt || !evt.templatePageWidthPt || !evt.templatePageHeightPt) {
      return NextResponse.json({ error: "Upload a template image before placing fields" }, { status: 400 });
    }

    const body = (await request.json().catch(() => null)) as {
      fields?: DomFieldInput[];
      canvas?: { widthPx: number; heightPx: number };
    } | null;

    if (!body?.fields || !body.canvas) {
      return NextResponse.json({ error: "fields and canvas are required" }, { status: 400 });
    }

    const page = { widthPt: evt.templatePageWidthPt, heightPt: evt.templatePageHeightPt };
    const canvas = body.canvas;

    const converted: TemplateField[] = [];
    for (const f of body.fields) {
      if (!isStandardFont(f.font)) {
        return NextResponse.json({ error: `Unsupported font: ${f.font}` }, { status: 400 });
      }
      const pdfPoint = domToPdf({ x: f.xPx, y: f.yPx }, canvas, page);
      converted.push({
        key: f.key,
        xPt: pdfPoint.x,
        yPt: pdfPoint.y,
        fontSizePt: domFontSizeToPdf(f.fontSizePx, canvas, page),
        font: f.font,
        color: f.color,
        maxWidthPt: f.maxWidthPx !== undefined ? domLengthToPdf(f.maxWidthPx, canvas, page) : undefined,
      });
    }

    const [updated] = await db
      .update(event)
      // A changed field position/size/font invalidates any prior dry-run review --
      // nobody has seen a preview with this placement yet.
      .set({ templateFields: converted, lastDryRunAt: null, dryRunApprovedAt: null, dryRunApprovedByUserId: null })
      .where(eq(event.id, eventId))
      .returning();
    return NextResponse.json({ event: updated });
  });
}
