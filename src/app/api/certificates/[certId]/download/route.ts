import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "../../../../../db";
import { certificate } from "../../../../../db/schema";
import { getObjectStorage } from "../../../../../lib/storage";

// Deliberately unauthenticated: the ULID cert_id in the URL is the
// capability. Anyone who knows it (from the delivery email, or the
// certificate holder sharing it) can download the PDF -- same trust model
// as the certificate itself.
export async function GET(_request: Request, { params }: { params: Promise<{ certId: string }> }) {
  const { certId } = await params;
  const db = getDb();
  const [cert] = await db.select().from(certificate).where(eq(certificate.id, certId)).limit(1);
  if (!cert) return NextResponse.json({ error: "Certificate not found" }, { status: 404 });

  const bytes = await getObjectStorage().getObject(cert.r2Key);
  return new NextResponse(Buffer.from(bytes), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `inline; filename="certificate-${certId}.pdf"`,
    },
  });
}
