import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "../../../../db";
import { UnreadableCertificateError, verifyUploadedCertificate } from "../../../../lib/certificates/verifyUpload";

const MAX_PDF_BYTES = 10 * 1024 * 1024; // 10 MB -- comfortably above any real certificate PDF

export async function POST(request: NextRequest) {
  // Cheap pre-check before buffering the body into formData() -- this route
  // is public and unauthenticated (unlike Fix 9's organizer-only upload
  // routes), so an oversized request should be rejected before doing any
  // parsing work at all. content-length can be absent or slightly off from
  // the actual decoded file size (multipart framing overhead), so the
  // file.size check below remains the authoritative one.
  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_PDF_BYTES) {
    return NextResponse.json({ error: `PDF is too large (max ${MAX_PDF_BYTES / 1024 / 1024} MB).` }, { status: 413 });
  }

  const formData = await request.formData();
  const file = formData.get("pdf");
  if (!(file instanceof File)) return NextResponse.json({ error: "Missing pdf file." }, { status: 400 });
  if (file.size === 0) return NextResponse.json({ error: "Uploaded file is empty." }, { status: 400 });
  if (file.size > MAX_PDF_BYTES) {
    return NextResponse.json({ error: `PDF is too large (max ${MAX_PDF_BYTES / 1024 / 1024} MB).` }, { status: 413 });
  }

  const pdfBytes = new Uint8Array(await file.arrayBuffer());
  const db = getDb();

  try {
    const result = await verifyUploadedCertificate(db, pdfBytes);
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof UnreadableCertificateError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    throw err;
  }
}
