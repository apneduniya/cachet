import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "../../../../../db";
import { event } from "../../../../../db/schema";
import { withOrgMembership } from "../../../../../lib/auth/requireMembership";
import { inferTemplateFormat, templateFormatToContentType } from "../../../../../lib/pdf/templateFormat";
import { getObjectStorage } from "../../../../../lib/storage";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id: eventId } = await params;
  return withOrgMembership(eventId, "member", async () => {
    const db = getDb();
    const [evt] = await db.select({ templateImageKey: event.templateImageKey }).from(event).where(eq(event.id, eventId)).limit(1);
    if (!evt?.templateImageKey) return NextResponse.json({ error: "No template uploaded" }, { status: 404 });

    const bytes = await getObjectStorage().getObject(evt.templateImageKey);
    const contentType = templateFormatToContentType(inferTemplateFormat(evt.templateImageKey));
    return new NextResponse(Buffer.from(bytes), {
      headers: {
        "content-type": contentType,
        // Safe to cache indefinitely: the key is a fresh ulid per upload (see
        // template/route.ts), so the same key always serves the same bytes.
        "cache-control": "private, max-age=31536000, immutable",
      },
    });
  });
}
