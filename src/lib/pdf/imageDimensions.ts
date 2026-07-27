/**
 * 96 DPI assumption for uploaded template images -- documented default, not a
 * measured fact about any given file. 1 PDF point = 1/72 inch, so px * 72/96 = px * 0.75.
 */
export function pxToPt(px: number): number {
  return px * 0.75;
}

/** Inverse of pxToPt — used to reconstruct the editor's canvas size from a stored page size alone (e.g. on page reload, before the <img> has loaded). */
export function ptToPx(pt: number): number {
  return pt / 0.75;
}
