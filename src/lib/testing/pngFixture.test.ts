import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { makeSolidColorPng } from "./pngFixture";

describe("makeSolidColorPng", () => {
  it("produces a real PNG that sharp can decode, at the requested size", async () => {
    const png = makeSolidColorPng(800, 600);
    const metadata = await sharp(png).metadata();
    expect(metadata).toMatchObject({ width: 800, height: 600 });
  });

  it("works at odd, non-round sizes too", async () => {
    const png = makeSolidColorPng(37, 91);
    const metadata = await sharp(png).metadata();
    expect(metadata).toMatchObject({ width: 37, height: 91 });
  });
});
