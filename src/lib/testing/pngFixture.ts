import { deflateSync, crc32 } from "node:zlib";

/**
 * Minimal PNG encoder for test/seed fixtures only -- produces an
 * uncompressed-filter, 8-bit RGB PNG of a solid color at any size. Not for
 * production use. Verified by round-tripping through pdf-lib's embedPng in
 * generate.test.ts and imageDimensions.test.ts.
 */
export function makeSolidColorPng(widthPx: number, heightPx: number, rgb: [number, number, number] = [230, 230, 235]): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(widthPx, 0);
  ihdrData.writeUInt32BE(heightPx, 4);
  ihdrData.writeUInt8(8, 8); // bit depth
  ihdrData.writeUInt8(2, 9); // color type: RGB
  ihdrData.writeUInt8(0, 10); // compression
  ihdrData.writeUInt8(0, 11); // filter
  ihdrData.writeUInt8(0, 12); // interlace
  const ihdr = makeChunk("IHDR", ihdrData);

  const rowBytes = 1 + widthPx * 3; // filter byte + RGB per pixel
  const raw = Buffer.alloc(rowBytes * heightPx);
  for (let y = 0; y < heightPx; y++) {
    const rowStart = y * rowBytes;
    raw[rowStart] = 0; // filter type "none"
    for (let x = 0; x < widthPx; x++) {
      const pixelStart = rowStart + 1 + x * 3;
      raw[pixelStart] = rgb[0];
      raw[pixelStart + 1] = rgb[1];
      raw[pixelStart + 2] = rgb[2];
    }
  }
  const idat = makeChunk("IDAT", deflateSync(raw));
  const iend = makeChunk("IEND", Buffer.alloc(0));

  return Buffer.concat([signature, ihdr, idat, iend]);
}

function makeChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([length, typeBuf, data, crc]);
}
