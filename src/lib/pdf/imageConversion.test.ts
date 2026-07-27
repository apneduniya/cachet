import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { convertImageToPng, looksLikeHeic } from "./imageConversion";
import { makeSolidColorPng } from "../testing/pngFixture";

const SMALL_VIEWBOX_SVG = Buffer.from(
  `<svg viewBox="0 0 100 60" xmlns="http://www.w3.org/2000/svg"><rect width="100" height="60" fill="pink"/></svg>`
);
const EXPLICIT_SIZE_SVG = Buffer.from(
  `<svg width="1200" height="800" viewBox="0 0 1200 800" xmlns="http://www.w3.org/2000/svg"><rect width="1200" height="800" fill="lightblue"/></svg>`
);
// No explicit width/height, and an extreme aspect ratio -- would rasterize
// at a tiny viewBox-unit size, then need upscaling far enough to blow past
// sharp's default pixel-count limit if bounded by width alone.
const EXTREME_ASPECT_RATIO_SVG = Buffer.from(
  `<svg viewBox="0 0 100 50000" xmlns="http://www.w3.org/2000/svg"><rect width="100" height="50000" fill="pink"/></svg>`
);

describe("convertImageToPng", () => {
  it("passes a PNG through unchanged in dimensions", async () => {
    const png = makeSolidColorPng(800, 600);
    const result = await convertImageToPng(png);
    expect(result.widthPx).toBe(800);
    expect(result.heightPx).toBe(600);
  });

  it("upscales a small-viewBox SVG (no explicit width/height) to a usable resolution", async () => {
    const result = await convertImageToPng(SMALL_VIEWBOX_SVG);
    // Verified default behavior would produce 100x60 -- must not ship that as a certificate template.
    expect(result.widthPx).toBeGreaterThanOrEqual(1200);
    expect(result.heightPx).toBeGreaterThan(600); // 60/100 aspect preserved, scaled up
  });

  it("leaves an SVG with explicit width/height at its stated size", async () => {
    const result = await convertImageToPng(EXPLICIT_SIZE_SVG);
    expect(result.widthPx).toBe(1200);
    expect(result.heightPx).toBe(800);
  });

  it("produces real, decodable PNG bytes regardless of input format", async () => {
    const result = await convertImageToPng(EXPLICIT_SIZE_SVG);
    // PNG signature: 89 50 4E 47 0D 0A 1A 0A
    expect(Array.from(result.pngBytes.slice(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  });

  it("throws a clear error for genuinely non-image input", async () => {
    const notAnImage = Buffer.from("this is not an image at all, just plain text");
    await expect(convertImageToPng(notAnImage)).rejects.toThrow();
  });

  it("converts an extreme-aspect-ratio SVG instead of exceeding sharp's pixel limits", async () => {
    // Bounding the upscale by width alone would compute a ~12x scale here
    // (1200/100), rasterizing to roughly 1200x600,000px and throwing --
    // first past the total-pixel-count limit, and even after bounding for
    // that, still past libvips' separate 32767-per-axis SVG limit. For this
    // 1:500 ratio there's no scale that both reaches 1200px wide AND keeps
    // height under 32767 -- the fix's job is converting successfully within
    // whatever scale the hard limits actually allow, not hitting 1200px
    // unconditionally.
    const result = await convertImageToPng(EXTREME_ASPECT_RATIO_SVG);
    expect(result.heightPx).toBeLessThanOrEqual(32767);
    expect(result.widthPx * result.heightPx).toBeLessThanOrEqual(268_402_689);
    // Aspect ratio roughly preserved (50000/100 = 500) -- not exact because
    // width and height each round independently to whole pixels, and that
    // rounding is proportionally larger at the very small integer widths
    // this pathological ratio produces.
    const aspectRatio = result.heightPx / result.widthPx;
    expect(aspectRatio).toBeGreaterThan(450);
    expect(aspectRatio).toBeLessThan(550);
  });

  it("applies EXIF orientation instead of storing the raw sensor layout", async () => {
    // A 100x50 image tagged Orientation=6 ("rotate 90° CW to display
    // correctly") should come out 50x100 -- the orientation actually
    // applied, not the pre-rotation pixel dimensions.
    const rawJpeg = await sharp(makeSolidColorPng(100, 50))
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();

    const result = await convertImageToPng(new Uint8Array(rawJpeg));
    expect(result.widthPx).toBe(50);
    expect(result.heightPx).toBe(100);
  });
});

describe("looksLikeHeic", () => {
  function fakeIsoBmffHeader(majorBrand: string): Uint8Array {
    const header = new Uint8Array(12);
    // bytes 0-3: box size (irrelevant to detection, any value works)
    header.set([0, 0, 0, 24], 0);
    // bytes 4-7: "ftyp"
    header.set(new TextEncoder().encode("ftyp"), 4);
    // bytes 8-11: major brand
    header.set(new TextEncoder().encode(majorBrand), 8);
    return header;
  }

  it("detects the common HEIC major brand", () => {
    expect(looksLikeHeic(fakeIsoBmffHeader("heic"))).toBe(true);
  });

  it("detects other unambiguous brands in the HEIC/HEIF family", () => {
    expect(looksLikeHeic(fakeIsoBmffHeader("heix"))).toBe(true);
    expect(looksLikeHeic(fakeIsoBmffHeader("hevc"))).toBe(true);
  });

  it("does not flag AVIF, a different ftyp brand sharp genuinely supports", () => {
    expect(looksLikeHeic(fakeIsoBmffHeader("avif"))).toBe(false);
  });

  it("does not flag mif1/msf1 -- ambiguous generic MIAF brands also valid for genuine AVIF, not exclusively HEIC", () => {
    // Real HEIC photos use "heic"/"heix" as major brand (still covered
    // above); mif1/msf1 are spec-legal for AVIF-coded MIAF stills too, so
    // pre-rejecting them risked false-positives with no real HEIC coverage
    // gained in return.
    expect(looksLikeHeic(fakeIsoBmffHeader("mif1"))).toBe(false);
    expect(looksLikeHeic(fakeIsoBmffHeader("msf1"))).toBe(false);
  });

  it("does not flag a real PNG", () => {
    const png = makeSolidColorPng(10, 10);
    expect(looksLikeHeic(png)).toBe(false);
  });

  it("does not flag a real SVG", () => {
    expect(looksLikeHeic(SMALL_VIEWBOX_SVG)).toBe(false);
  });

  it("does not crash on very short input", () => {
    expect(looksLikeHeic(new Uint8Array([1, 2, 3]))).toBe(false);
  });
});
