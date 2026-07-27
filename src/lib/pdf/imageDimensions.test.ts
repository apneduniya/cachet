import { describe, expect, it } from "vitest";
import { pxToPt } from "./imageDimensions";

describe("pxToPt", () => {
  it("converts at 96 DPI (px * 0.75)", () => {
    expect(pxToPt(96)).toBe(72);
    expect(pxToPt(1000)).toBeCloseTo(750);
  });
});
