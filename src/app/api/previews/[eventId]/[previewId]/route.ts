import { NextResponse } from "next/server";
import { withOrgMembership } from "../../../../../lib/auth/requireMembership";
import { getObjectStorage } from "../../../../../lib/storage";

export async function GET(_request: Request, { params }: { params: Promise<{ eventId: string; previewId: string }> }) {
  const { eventId, previewId } = await params;
  return withOrgMembership(eventId, "member", async () => {
    try {
      const bytes = await getObjectStorage().getObject(`previews/${eventId}/${previewId}.pdf`);
      return new NextResponse(Buffer.from(bytes), {
        headers: { "content-type": "application/pdf", "content-disposition": "inline; filename=\"preview.pdf\"" },
      });
    } catch {
      return NextResponse.json({ error: "Preview not found or expired" }, { status: 404 });
    }
  });
}
