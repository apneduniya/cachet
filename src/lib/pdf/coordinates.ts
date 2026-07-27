/**
 * The template editor works in DOM/canvas space: origin top-left, y increases
 * downward, units are CSS pixels at the image's natural resolution shown on
 * screen. pdf-lib works in PDF space: origin bottom-left, y increases upward,
 * units are PDF points (1/72 inch).
 *
 * Every field placement must go through this module exactly once, at save
 * time. Never inline this arithmetic at a call site — see the plan's
 * Generation failure matrix ("coordinate origin flip").
 */

export interface DomPoint {
  /** px from the left edge of the rendered template image */
  x: number;
  /** px from the top edge of the rendered template image */
  y: number;
}

export interface PdfPoint {
  /** PDF points from the left edge of the page */
  x: number;
  /** PDF points from the bottom edge of the page */
  y: number;
}

export interface CanvasDimensions {
  /** natural width of the template image as rendered in the editor, in px */
  widthPx: number;
  /** natural height of the template image as rendered in the editor, in px */
  heightPx: number;
}

export interface PdfPageDimensions {
  /** PDF page width in points */
  widthPt: number;
  /** PDF page height in points */
  heightPt: number;
}

/**
 * Converts a point placed in the DOM editor into PDF point coordinates for
 * the page the certificate is rendered onto.
 *
 * The template image and the PDF page are assumed to represent the same
 * physical certificate at different scales — this function computes that
 * scale factor from the two supplied dimension pairs rather than assuming a
 * fixed DPI, so it's correct for any template resolution.
 */
export function domToPdf(point: DomPoint, canvas: CanvasDimensions, page: PdfPageDimensions): PdfPoint {
  if (canvas.widthPx <= 0 || canvas.heightPx <= 0) {
    throw new Error("canvas dimensions must be positive");
  }
  const scaleX = page.widthPt / canvas.widthPx;
  const scaleY = page.heightPt / canvas.heightPx;
  return {
    x: point.x * scaleX,
    // flip: DOM y is measured from the top, PDF y from the bottom
    y: page.heightPt - point.y * scaleY,
  };
}

/** Inverse of domToPdf — used to render the live preview from stored PDF-space field positions. */
export function pdfToDom(point: PdfPoint, canvas: CanvasDimensions, page: PdfPageDimensions): DomPoint {
  if (page.widthPt <= 0 || page.heightPt <= 0) {
    throw new Error("page dimensions must be positive");
  }
  const scaleX = canvas.widthPx / page.widthPt;
  const scaleY = canvas.heightPx / page.heightPt;
  return {
    x: point.x * scaleX,
    y: (page.heightPt - point.y) * scaleY,
  };
}

/**
 * Converts a font size chosen in the DOM editor (CSS px, relative to the
 * on-screen template image) into PDF points, using the same non-uniform
 * scale basis as domToPdf. Uses the vertical scale factor since font size is
 * conventionally measured along the vertical axis (cap height / em box).
 */
export function domFontSizeToPdf(fontSizePx: number, canvas: CanvasDimensions, page: PdfPageDimensions): number {
  const scaleY = page.heightPt / canvas.heightPx;
  return fontSizePx * scaleY;
}

/** Inverse of domFontSizeToPdf — used to render a stored PDF-space font size back in the DOM editor. */
export function pdfFontSizeToDom(fontSizePt: number, canvas: CanvasDimensions, page: PdfPageDimensions): number {
  const scaleY = canvas.heightPx / page.heightPt;
  return fontSizePt * scaleY;
}

/** Converts a horizontal length (e.g. a field's maxWidthPx) from DOM px to PDF points, using the same horizontal scale basis as domToPdf's x axis. */
export function domLengthToPdf(lengthPx: number, canvas: CanvasDimensions, page: PdfPageDimensions): number {
  const scaleX = page.widthPt / canvas.widthPx;
  return lengthPx * scaleX;
}
