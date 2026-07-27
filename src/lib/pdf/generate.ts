import fontkit from "@pdf-lib/fontkit";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRawStream,
  PDFStream,
  PDFString,
  decodePDFRawStream,
  rgb,
} from "pdf-lib";
import { isStandardFont, toStandardFont, type FontChoice } from "./fonts";

export interface TemplateField {
  key: string;
  xPt: number;
  yPt: number;
  fontSizePt: number;
  font: FontChoice;
  color?: { r: number; g: number; b: number }; // 0-1 range, defaults to black
  /** If set, text wider than this triggers auto-shrink (down to minFontSizePt), then a flag if still too wide. */
  maxWidthPt?: number;
}

export interface CredentialPayload {
  certId: string;
  eventId: string;
  eventName: string;
  organizationName: string;
  participantName: string;
  participantEmail: string;
  issuedAt: string; // ISO 8601
}

export interface GenerateCertificateOptions {
  templateImageBytes: Uint8Array;
  templateImageFormat: "png" | "jpg";
  pageWidthPt: number;
  pageHeightPt: number;
  fields: TemplateField[];
  /** field.key -> text to render, e.g. { name: "Alice Fernandes" } */
  values: Record<string, string>;
  credential: CredentialPayload;
  verifyBaseUrl: string;
  minFontSizePt?: number;
}

export interface FieldOverflow {
  key: string;
  requestedSizePt: number;
  usedSizePt: number;
  /** true if even the minimum font size didn't fit maxWidthPt */
  stillOverflowing: boolean;
}

export interface GenerateCertificateResult {
  pdfBytes: Uint8Array;
  overflows: FieldOverflow[];
}

/**
 * pdf-lib's standard fonts use WinAnsi encoding and THROW on any character
 * outside it (Devanagari, Arabic, CJK, etc.) — confirmed by running this
 * against a real Devanagari name, which crashed with
 * `WinAnsi cannot encode "अ" (0x0905)`. lib/csv/validate.ts already warns
 * about this at upload time, but a warning alone doesn't stop generation
 * from reaching the same crash later. This error makes that failure
 * catchable per-participant instead of aborting the whole batch — see
 * generateCertificatesBatch, which skips (not crashes on) this participant.
 */
export class UnencodableTextError extends Error {
  constructor(
    public readonly text: string,
    public readonly fieldKey: string
  ) {
    super(`Cannot render "${text}" for field "${fieldKey}" — the character set isn't supported by v1's standard fonts.`);
    this.name = "UnencodableTextError";
  }
}

const DEFAULT_MIN_FONT_SIZE_PT = 8;
const CREDENTIAL_ATTACHMENT_NAME = "credential.json";

/**
 * Generates one certificate PDF. Deterministic for a given input — call this
 * once per participant, keyed by participant_id (never by array index; see
 * the plan's "row misalignment" failure mode).
 */
export async function generateCertificatePdf(options: GenerateCertificateOptions): Promise<GenerateCertificateResult> {
  const minFontSizePt = options.minFontSizePt ?? DEFAULT_MIN_FONT_SIZE_PT;
  const pdfDoc = await PDFDocument.create();
  pdfDoc.registerFontkit(fontkit); // unconditional: makes a future custom-font upload a data change, not a code change

  const page = pdfDoc.addPage([options.pageWidthPt, options.pageHeightPt]);

  const templateImage =
    options.templateImageFormat === "png"
      ? await pdfDoc.embedPng(options.templateImageBytes)
      : await pdfDoc.embedJpg(options.templateImageBytes);
  page.drawImage(templateImage, {
    x: 0,
    y: 0,
    width: options.pageWidthPt,
    height: options.pageHeightPt,
  });

  const overflows: FieldOverflow[] = [];
  const fontCache = new Map<FontChoice, Awaited<ReturnType<typeof pdfDoc.embedFont>>>();

  for (const field of options.fields) {
    const text = options.values[field.key];
    if (text === undefined) continue; // field defined on the template but not supplied for this participant — skip, don't crash

    if (!isStandardFont(field.font)) {
      throw new Error(`Unsupported font "${field.font}" for field "${field.key}". v1 only ships standard fonts.`);
    }

    let font = fontCache.get(field.font);
    if (!font) {
      font = await pdfDoc.embedFont(toStandardFont(field.font));
      fontCache.set(field.font, font);
    }

    try {
      font.encodeText(text); // throws synchronously if any character is unencodable -- fail fast, before drawing
    } catch {
      throw new UnencodableTextError(text, field.key);
    }

    let fontSizePt = field.fontSizePt;
    if (field.maxWidthPt) {
      const naturalWidth = font.widthOfTextAtSize(text, fontSizePt);
      if (naturalWidth > field.maxWidthPt) {
        // one-shot proportional shrink, not iterative stepping -- exact and fast
        const shrunk = fontSizePt * (field.maxWidthPt / naturalWidth);
        fontSizePt = Math.max(minFontSizePt, shrunk);
        const stillOverflowing = font.widthOfTextAtSize(text, fontSizePt) > field.maxWidthPt;
        overflows.push({ key: field.key, requestedSizePt: field.fontSizePt, usedSizePt: fontSizePt, stillOverflowing });
      }
    }

    const color = field.color ?? { r: 0, g: 0, b: 0 };
    page.drawText(text, {
      x: field.xPt,
      y: field.yPt,
      size: fontSizePt,
      font,
      color: rgb(color.r, color.g, color.b),
    });
  }

  // Human-eyeball durability line -- visible even if nobody extracts the attachment below.
  const footerFont = await pdfDoc.embedFont(toStandardFont("Helvetica"));
  const footerText = `Certificate ID: ${options.credential.certId}  ·  Verify at ${options.verifyBaseUrl}/${options.credential.certId}`;
  const footerSize = 7;
  const footerWidth = footerFont.widthOfTextAtSize(footerText, footerSize);
  page.drawText(footerText, {
    x: (options.pageWidthPt - footerWidth) / 2,
    y: 10,
    size: footerSize,
    font: footerFont,
    color: rgb(0.4, 0.4, 0.4),
  });

  // The durability rule: this JSON is extractable from the PDF file alone, with no server involved.
  const credentialBytes = new TextEncoder().encode(JSON.stringify(options.credential, null, 2));
  await pdfDoc.attach(credentialBytes, CREDENTIAL_ATTACHMENT_NAME, {
    mimeType: "application/json",
    description: "Cachet certificate credential — issuer, event, recipient, and issue date.",
  });

  const pdfBytes = await pdfDoc.save();
  return { pdfBytes, overflows };
}

/**
 * pdf-lib has no public read API for attachments (only `attach()` to write
 * them) — verified against the installed package's PDFDocument.d.ts, which
 * exposes no `getAttachments`. This walks the PDF's Names/EmbeddedFiles name
 * tree directly, per the pdf-lib maintainer's own workaround:
 * https://github.com/Hopding/pdf-lib/issues/534 (including the /Kids
 * fallback a later commenter found necessary for some PDF/A-3 writers).
 */
function extractRawAttachments(pdfDoc: PDFDocument): { name: string; fileSpec: PDFDict }[] {
  if (!pdfDoc.catalog.has(PDFName.of("Names"))) return [];
  const namesRoot = pdfDoc.catalog.lookup(PDFName.of("Names"), PDFDict);

  if (!namesRoot.has(PDFName.of("EmbeddedFiles"))) return [];
  let embeddedFiles = namesRoot.lookup(PDFName.of("EmbeddedFiles"), PDFDict);

  if (!embeddedFiles.has(PDFName.of("Names")) && embeddedFiles.has(PDFName.of("Kids"))) {
    embeddedFiles = embeddedFiles.lookup(PDFName.of("Kids"), PDFArray).lookup(0, PDFDict);
  }
  if (!embeddedFiles.has(PDFName.of("Names"))) return [];

  const nameArray = embeddedFiles.lookup(PDFName.of("Names"), PDFArray);
  const result: { name: string; fileSpec: PDFDict }[] = [];
  for (let i = 0; i < nameArray.size(); i += 2) {
    const fileName = nameArray.lookup(i) as PDFHexString | PDFString;
    const fileSpec = nameArray.lookup(i + 1, PDFDict);
    result.push({ name: fileName.decodeText(), fileSpec });
  }
  return result;
}

const CREDENTIAL_PAYLOAD_STRING_KEYS = [
  "certId",
  "eventId",
  "eventName",
  "organizationName",
  "participantName",
  "participantEmail",
  "issuedAt",
] as const;

/**
 * The attachment bytes are attacker-controlled input to any caller that
 * accepts an arbitrary uploaded PDF (see /api/verify/upload) — `JSON.parse`
 * happily returns `null`, `42`, `"a string"`, or `{"certId": 123}` without
 * throwing, so an unchecked cast here would let a malformed-but-parseable
 * attachment reach a caller as if it were a real CredentialPayload, crashing
 * later (e.g. `credential.certId` on `null`) well outside this function's
 * own try/catch.
 */
function isCredentialPayload(value: unknown): value is CredentialPayload {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return CREDENTIAL_PAYLOAD_STRING_KEYS.every((key) => typeof v[key] === "string");
}

/** Inverse of the embedding above — used by tests and the /verify page's offline-validity check. */
export async function extractCredentialFromPdf(pdfBytes: Uint8Array): Promise<CredentialPayload> {
  const pdfDoc = await PDFDocument.load(pdfBytes);
  const match = extractRawAttachments(pdfDoc).find((a) => a.name === CREDENTIAL_ATTACHMENT_NAME);
  if (!match) throw new Error(`No "${CREDENTIAL_ATTACHMENT_NAME}" attachment found in PDF.`);

  const stream = match.fileSpec.lookup(PDFName.of("EF"), PDFDict).lookup(PDFName.of("F"), PDFStream) as PDFRawStream;
  const bytes = decodePDFRawStream(stream).decode();
  const parsed = JSON.parse(new TextDecoder().decode(bytes));
  if (!isCredentialPayload(parsed)) throw new Error("Malformed credential data in PDF attachment.");
  return parsed;
}
