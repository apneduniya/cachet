import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { extractCredentialFromPdf, generateCertificatePdf, type CredentialPayload } from "./generate";

// Minimal 1x1 transparent PNG -- just needs to be a structurally valid PNG for embedPng to accept.
const ONE_PX_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);

function baseCredential(): CredentialPayload {
  return {
    certId: "01HZX0EXAMPLE00000000000",
    eventId: "evt_123",
    eventName: "HackSprint 2026",
    organizationName: "Test College Tech Club",
    participantName: "Alice Fernandes",
    participantEmail: "alice.fernandes@example.edu",
    issuedAt: "2026-07-26T00:00:00.000Z",
  };
}

describe("generateCertificatePdf + extractCredentialFromPdf", () => {
  it("produces a PDF whose embedded credential round-trips exactly", async () => {
    const credential = baseCredential();
    const { pdfBytes, overflows } = await generateCertificatePdf({
      templateImageBytes: ONE_PX_PNG,
      templateImageFormat: "png",
      pageWidthPt: 792,
      pageHeightPt: 612,
      fields: [{ key: "name", xPt: 100, yPt: 300, fontSizePt: 24, font: "Helvetica" }],
      values: { name: credential.participantName },
      credential,
      verifyBaseUrl: "https://cachet.example/verify",
    });

    expect(pdfBytes.byteLength).toBeGreaterThan(0);
    expect(overflows).toHaveLength(0);

    const extracted = await extractCredentialFromPdf(pdfBytes);
    expect(extracted).toEqual(credential);
  });

  it("round-trips correctly for two different participants without mixing them up", async () => {
    const credA = { ...baseCredential(), certId: "cert-a", participantName: "Alice A" };
    const credB = { ...baseCredential(), certId: "cert-b", participantName: "Bob B" };

    const fields = [{ key: "name", xPt: 100, yPt: 300, fontSizePt: 24, font: "Helvetica" as const }];
    const pdfA = await generateCertificatePdf({
      templateImageBytes: ONE_PX_PNG,
      templateImageFormat: "png",
      pageWidthPt: 792,
      pageHeightPt: 612,
      fields,
      values: { name: credA.participantName },
      credential: credA,
      verifyBaseUrl: "https://cachet.example/verify",
    });
    const pdfB = await generateCertificatePdf({
      templateImageBytes: ONE_PX_PNG,
      templateImageFormat: "png",
      pageWidthPt: 792,
      pageHeightPt: 612,
      fields,
      values: { name: credB.participantName },
      credential: credB,
      verifyBaseUrl: "https://cachet.example/verify",
    });

    expect((await extractCredentialFromPdf(pdfA.pdfBytes)).certId).toBe("cert-a");
    expect((await extractCredentialFromPdf(pdfB.pdfBytes)).certId).toBe("cert-b");
  });

  it("auto-shrinks an overflowing name and flags it", async () => {
    const credential = baseCredential();
    const longName = "A Very Long Participant Name That Will Definitely Overflow The Box";
    const { overflows } = await generateCertificatePdf({
      templateImageBytes: ONE_PX_PNG,
      templateImageFormat: "png",
      pageWidthPt: 792,
      pageHeightPt: 612,
      fields: [{ key: "name", xPt: 100, yPt: 300, fontSizePt: 40, font: "Helvetica", maxWidthPt: 150 }],
      values: { name: longName },
      credential: { ...credential, participantName: longName },
      verifyBaseUrl: "https://cachet.example/verify",
    });

    expect(overflows).toHaveLength(1);
    expect(overflows[0].usedSizePt).toBeLessThan(40);
    expect(overflows[0].usedSizePt).toBeGreaterThanOrEqual(8); // the default floor
  });

  it("flags stillOverflowing when even the font-size floor doesn't fit", async () => {
    const credential = baseCredential();
    const longName = "An Extremely Long Participant Name That Will Never Fit No Matter What";
    const { overflows } = await generateCertificatePdf({
      templateImageBytes: ONE_PX_PNG,
      templateImageFormat: "png",
      pageWidthPt: 792,
      pageHeightPt: 612,
      fields: [{ key: "name", xPt: 100, yPt: 300, fontSizePt: 40, font: "Helvetica", maxWidthPt: 20 }],
      values: { name: longName },
      credential: { ...credential, participantName: longName },
      verifyBaseUrl: "https://cachet.example/verify",
      minFontSizePt: 8,
    });

    expect(overflows[0].stillOverflowing).toBe(true);
    expect(overflows[0].usedSizePt).toBe(8);
  });

  it("skips a field with no supplied value instead of crashing", async () => {
    const credential = baseCredential();
    const { pdfBytes } = await generateCertificatePdf({
      templateImageBytes: ONE_PX_PNG,
      templateImageFormat: "png",
      pageWidthPt: 792,
      pageHeightPt: 612,
      fields: [
        { key: "name", xPt: 100, yPt: 300, fontSizePt: 24, font: "Helvetica" },
        { key: "role", xPt: 100, yPt: 250, fontSizePt: 18, font: "Helvetica" },
      ],
      values: { name: credential.participantName }, // "role" deliberately omitted
      credential,
      verifyBaseUrl: "https://cachet.example/verify",
    });
    expect(pdfBytes.byteLength).toBeGreaterThan(0);
  });

  it("rejects a credential.json attachment that is valid JSON but not a CredentialPayload shape", async () => {
    // Regression guard: JSON.parse("null") succeeds, and an unchecked cast
    // would let this reach a caller as if it were real credential data,
    // crashing later (e.g. `.certId` on null) far outside this function's
    // own try/catch -- especially dangerous for a caller that accepts
    // arbitrary uploaded PDFs (verifyUploadedCertificate).
    const pdfDoc = await PDFDocument.create();
    pdfDoc.addPage([100, 100]);
    await pdfDoc.attach(new TextEncoder().encode("null"), "credential.json", { mimeType: "application/json" });
    const pdfBytes = await pdfDoc.save();
    await expect(extractCredentialFromPdf(pdfBytes)).rejects.toThrow(/malformed credential/i);
  });

  it("rejects a credential.json attachment missing required string fields", async () => {
    const pdfDoc = await PDFDocument.create();
    pdfDoc.addPage([100, 100]);
    await pdfDoc.attach(new TextEncoder().encode(JSON.stringify({ certId: 12345 })), "credential.json", {
      mimeType: "application/json",
    });
    const pdfBytes = await pdfDoc.save();
    await expect(extractCredentialFromPdf(pdfBytes)).rejects.toThrow(/malformed credential/i);
  });

  it("rejects an unsupported font instead of silently substituting one", async () => {
    const credential = baseCredential();
    await expect(
      generateCertificatePdf({
        templateImageBytes: ONE_PX_PNG,
        templateImageFormat: "png",
        pageWidthPt: 792,
        pageHeightPt: 612,
        // @ts-expect-error -- deliberately invalid font to test the runtime guard
        fields: [{ key: "name", xPt: 100, yPt: 300, fontSizePt: 24, font: "ComicSans" }],
        values: { name: credential.participantName },
        credential,
        verifyBaseUrl: "https://cachet.example/verify",
      })
    ).rejects.toThrow(/unsupported font/i);
  });
});
