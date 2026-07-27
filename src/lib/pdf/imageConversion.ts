import sharp from "sharp";

export interface ConvertedImage {
  pngBytes: Uint8Array;
  widthPx: number;
  heightPx: number;
}

/**
 * Below this width (px), a rasterized SVG is re-rendered at a higher density
 * rather than accepted as-is. Verified empirically: an SVG with only a
 * viewBox (no explicit width/height) rasterizes at the tiny viewBox unit
 * size by default (a `viewBox="0 0 100 60"` SVG with no width/height came out
 * as exactly 100x60px) -- unusable as a full-page certificate template.
 */
const MIN_SVG_RASTER_WIDTH_PX = 1200;

/** Verified empirically: sharp's default rasterization density is 72 DPI (density:300 on a 100px-wide SVG produced 417px = 100 * 300/72). */
const DEFAULT_SVG_DENSITY = 72;

/** Sharp's own default `limitInputPixels` (verified against sharp's type docs). Bounding the SVG upscale by this directly, rather than by width alone, means an extreme-aspect-ratio SVG gets scaled as far as sharp will actually allow instead of being rejected for exceeding a limit the upscale itself walked it into. */
const SHARP_DEFAULT_PIXEL_LIMIT = 268_402_689;

/** libvips/librsvg's own hard per-axis SVG raster limit, independent of the total-pixel-count limit above -- verified empirically (a 100x50000 viewBox threw "Input SVG image exceeds 32767x32767 pixel limit" even after being bounded under the total-pixel-count limit). */
const SVG_MAX_AXIS_PX = 32767;

/**
 * Converts any image format sharp can decode into PNG bytes, ready for
 * pdf-lib's `embedPng` (pdf-lib itself only has `embedPng`/`embedJpg` --
 * verified against its PDFDocument.d.ts, no generic embedImage). Confirmed
 * against this project's installed sharp build (`sharp.format`): JPEG, PNG,
 * WebP, GIF, AVIF, TIFF, and SVG can all be read. Multi-frame formats
 * (animated GIF, multi-page TIFF) use sharp's documented default of the
 * first frame/page only -- we want one static template image, not an
 * animation.
 *
 * Genuine HEIC/HEIF (the iPhone default photo format) is NOT supported --
 * confirmed by inspecting `sharp.format.heif`, whose `input.fileSuffix` is
 * `[".avif"]`, not `[".heic", ".heif"]`. The prebuilt libvips binary's HEIF
 * support is scoped to the royalty-free AVIF codec only; genuine HEIC
 * decoding needs a custom-compiled libvips with libheif, which isn't
 * something to take on for this project. See `looksLikeHeic` below for how
 * we detect and clearly reject that case instead of failing confusingly.
 */
export async function convertImageToPng(bytes: Uint8Array): Promise<ConvertedImage> {
  let image = sharp(bytes);
  const metadata = await image.metadata();

  if (!metadata.width || !metadata.height) {
    throw new Error("Could not determine the image's dimensions.");
  }

  if (metadata.format === "svg" && metadata.width < MIN_SVG_RASTER_WIDTH_PX) {
    // Bounded by both dimensions, not width alone -- an extreme aspect ratio
    // (e.g. very tall/narrow) could otherwise upscale past sharp's pixel
    // limit and get rejected with a confusing error instead of converting.
    const desiredScale = MIN_SVG_RASTER_WIDTH_PX / metadata.width;
    // 0.98 margin: width and height each round independently to whole
    // pixels, and the product of two independent roundings can land fractionally
    // above an exact-to-the-limit target -- verified empirically on a
    // 100x50000 viewBox, which overshot the limit by ~0.06% without this margin.
    const maxScaleForPixelLimit = 0.98 * Math.sqrt(SHARP_DEFAULT_PIXEL_LIMIT / (metadata.width * metadata.height));
    // A second, independent limit -- an extreme aspect ratio can stay under
    // the total-pixel-count limit while still blowing past the per-axis cap
    // (verified: the same 100x50000 fixture did exactly this).
    const maxScaleForAxisLimit = 0.98 * Math.min(SVG_MAX_AXIS_PX / metadata.width, SVG_MAX_AXIS_PX / metadata.height);
    const scale = Math.min(desiredScale, maxScaleForPixelLimit, maxScaleForAxisLimit);
    image = sharp(bytes, { density: DEFAULT_SVG_DENSITY * scale });
  }

  // EXIF auto-orient: a phone photo tagged e.g. Orientation=6 must come out
  // the way it displays in a photo viewer, not as the raw sensor pixel
  // layout. `.rotate()` with no arguments reads the EXIF orientation tag and
  // applies it; a no-op for inputs with no orientation tag (SVGs, etc).
  // `resolveWithObject` reports the ACTUAL output dimensions after rotation
  // (and after the SVG density rasterization above), not the pre-rotation
  // `metadata.width/height` -- those two can legitimately differ by 90
  // degrees and using the wrong one would store a mismatched width/height.
  const { data: pngBuffer, info } = await image.rotate().png().toBuffer({ resolveWithObject: true });

  return { pngBytes: pngBuffer, widthPx: info.width, heightPx: info.height };
}

/**
 * ISO-BMFF files (which HEIC/HEIF/AVIF/MP4 all are) always start with a
 * `ftyp` box: a 4-byte size, then the literal ASCII bytes "ftyp", then a
 * 4-byte major-brand code identifying the specific format. This checks that
 * structure and the brand against the known HEIC/HEIF family, to give a
 * specific, honest error instead of sharp's generic "unsupported image
 * format" when someone uploads an iPhone photo straight off the camera.
 * If a brand isn't in this list, sharp's own error is still a correct
 * (if less specific) fallback -- this is a UX nicety layered on a
 * fallback, not the only thing standing between garbage input and a crash.
 *
 * Deliberately excludes the generic MIAF brands `mif1`/`msf1`: real iPhone
 * HEIC photos use `heic`/`heix` as major brand (both still covered below),
 * while `mif1`/`msf1` are also valid major-brand values for genuinely
 * AVIF-coded (sharp-decodable) still images -- keeping them here risked
 * rejecting a legitimate AVIF upload as "HEIC" with no real HEIC coverage
 * gained in return.
 */
const HEIC_FAMILY_BRANDS = new Set(["heic", "heix", "heim", "heis", "hevc", "hevx", "hevm", "hevs"]);

export function looksLikeHeic(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  const isFtyp = bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70; // "ftyp"
  if (!isFtyp) return false;
  const majorBrand = new TextDecoder().decode(bytes.slice(8, 12)).toLowerCase();
  return HEIC_FAMILY_BRANDS.has(majorBrand);
}
