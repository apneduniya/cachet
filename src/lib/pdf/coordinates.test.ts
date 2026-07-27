import { describe, expect, it } from "vitest";
import { domFontSizeToPdf, domToPdf, pdfFontSizeToDom, pdfToDom } from "./coordinates";

const canvas = { widthPx: 1000, heightPx: 700 };
const page = { widthPt: 792, heightPt: 612 }; // US Letter landscape, in points

describe("domToPdf", () => {
  it("flips y: a point at the top of the DOM lands at the top of the PDF page", () => {
    const result = domToPdf({ x: 0, y: 0 }, canvas, page);
    expect(result.y).toBeCloseTo(page.heightPt, 5);
  });

  it("flips y: a point at the bottom of the DOM lands at y=0 in PDF space", () => {
    const result = domToPdf({ x: 0, y: canvas.heightPx }, canvas, page);
    expect(result.y).toBeCloseTo(0, 5);
  });

  it("scales x proportionally to the page/canvas width ratio", () => {
    const result = domToPdf({ x: canvas.widthPx / 2, y: 0 }, canvas, page);
    expect(result.x).toBeCloseTo(page.widthPt / 2, 5);
  });

  it("handles a center point consistently", () => {
    const result = domToPdf({ x: 500, y: 350 }, canvas, page);
    expect(result.x).toBeCloseTo(396, 5);
    expect(result.y).toBeCloseTo(306, 5);
  });

  it("round-trips through pdfToDom", () => {
    const original = { x: 237, y: 84 };
    const pdfPoint = domToPdf(original, canvas, page);
    const roundTripped = pdfToDom(pdfPoint, canvas, page);
    expect(roundTripped.x).toBeCloseTo(original.x, 5);
    expect(roundTripped.y).toBeCloseTo(original.y, 5);
  });

  it("throws on non-positive canvas dimensions rather than producing Infinity/NaN silently", () => {
    expect(() => domToPdf({ x: 0, y: 0 }, { widthPx: 0, heightPx: 700 }, page)).toThrow();
  });
});

describe("domFontSizeToPdf", () => {
  it("scales font size using the vertical axis ratio", () => {
    const size = domFontSizeToPdf(20, canvas, page);
    expect(size).toBeCloseTo(20 * (page.heightPt / canvas.heightPx), 5);
  });

  it("round-trips through pdfFontSizeToDom", () => {
    const original = 24;
    const pdfSize = domFontSizeToPdf(original, canvas, page);
    expect(pdfFontSizeToDom(pdfSize, canvas, page)).toBeCloseTo(original, 5);
  });
});
