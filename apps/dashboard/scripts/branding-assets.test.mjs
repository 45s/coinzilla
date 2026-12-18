import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { inflateSync } from "node:zlib";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function crc32(bytes) {
  let crc = 0xffffffff;

  for (const byte of bytes) {
    crc ^= byte;

    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ ((crc & 1) === 1 ? 0xedb88320 : 0);
    }
  }

  return (crc ^ 0xffffffff) >>> 0;
}

function decodePng(mascot) {
  assert.ok(
    mascot.subarray(0, 8).equals(PNG_SIGNATURE),
    "The local mascot asset must start with the complete PNG signature.",
  );

  const chunks = [];
  const imageData = [];
  let offset = PNG_SIGNATURE.length;
  let ended = false;

  while (offset < mascot.length) {
    assert.ok(
      offset + 12 <= mascot.length,
      "Every PNG chunk must include its length, type, and CRC fields.",
    );

    const length = mascot.readUInt32BE(offset);
    const type = mascot.toString("ascii", offset + 4, offset + 8);
    const chunkEnd = offset + 12 + length;

    assert.ok(
      chunkEnd <= mascot.length,
      `PNG ${type} chunk must not extend beyond the end of the mascot asset.`,
    );

    const data = mascot.subarray(offset + 8, offset + 8 + length);
    const expectedCrc = mascot.readUInt32BE(offset + 8 + length);
    const actualCrc = crc32(mascot.subarray(offset + 4, offset + 8 + length));

    assert.equal(
      actualCrc,
      expectedCrc,
      `PNG ${type} chunk must have a valid CRC so browsers can decode the mascot reliably.`,
    );

    chunks.push({ type, data });

    if (type === "IDAT") {
      imageData.push(data);
    }

    offset = chunkEnd;

    if (type === "IEND") {
      assert.equal(length, 0, "The PNG IEND chunk must have an empty payload.");
      ended = true;
      break;
    }
  }

  assert.ok(ended, "The mascot PNG must contain a complete IEND chunk.");
  assert.equal(offset, mascot.length, "The mascot PNG must not contain truncated or trailing bytes.");

  const header = chunks[0];

  assert.equal(header?.type, "IHDR", "The first PNG chunk must define the image header.");
  assert.equal(header.data.length, 13, "The PNG IHDR chunk must contain all 13 required bytes.");
  assert.ok(imageData.length > 0, "The mascot PNG must contain at least one image-data chunk.");

  const width = header.data.readUInt32BE(0);
  const height = header.data.readUInt32BE(4);
  const bitDepth = header.data[8];
  const colorType = header.data[9];
  const interlaceMethod = header.data[12];

  assert.ok(width > 0 && height > 0, "The mascot PNG must declare non-zero image dimensions.");
  assert.equal(bitDepth, 8, "The mascot PNG must use the supported 8-bit channel depth.");
  assert.equal(colorType, 3, "The optimized mascot PNG must use indexed-color pixels.");
  assert.equal(interlaceMethod, 0, "The mascot PNG must use the supported non-interlaced layout.");

  const palette = chunks.find((chunk) => chunk.type === "PLTE")?.data;
  const transparency = chunks.find((chunk) => chunk.type === "tRNS")?.data;

  assert.ok(palette && palette.length > 0 && palette.length % 3 === 0, "The indexed PNG must contain a complete RGB palette.");
  assert.ok(transparency && transparency.includes(0), "The mascot PNG palette must retain fully transparent background pixels.");

  const paletteEntries = palette.length / 3;
  const decodedPixels = inflateSync(Buffer.concat(imageData));
  const expectedScanlineBytes = height * (1 + width);

  assert.equal(
    decodedPixels.length,
    expectedScanlineBytes,
    "The complete PNG image-data stream must decompress to every RGBA scanline.",
  );

  let previousRow = new Uint8Array(width);

  for (let row = 0; row < height; row += 1) {
    const rowOffset = row * (1 + width);
    const filter = decodedPixels[rowOffset];
    const currentRow = new Uint8Array(width);

    assert.ok(
      filter <= 4,
      `PNG scanline ${row + 1} must use a valid filter type from 0 through 4.`,
    );

    for (let column = 0; column < width; column += 1) {
      const filtered = decodedPixels[rowOffset + column + 1];
      const left = column > 0 ? currentRow[column - 1] : 0;
      const up = previousRow[column];
      const upperLeft = column > 0 ? previousRow[column - 1] : 0;
      let predictor = 0;

      if (filter === 1) {
        predictor = left;
      } else if (filter === 2) {
        predictor = up;
      } else if (filter === 3) {
        predictor = Math.floor((left + up) / 2);
      } else if (filter === 4) {
        const estimate = left + up - upperLeft;
        const leftDistance = Math.abs(estimate - left);
        const upDistance = Math.abs(estimate - up);
        const upperLeftDistance = Math.abs(estimate - upperLeft);
        predictor = leftDistance <= upDistance && leftDistance <= upperLeftDistance
          ? left
          : upDistance <= upperLeftDistance ? up : upperLeft;
      }

      currentRow[column] = (filtered + predictor) & 0xff;
      assert.ok(
        currentRow[column] < paletteEntries,
        `PNG scanline ${row + 1} pixel ${column + 1} must reference an existing palette entry.`,
      );
    }

    previousRow = currentRow;
  }

  return { width, height };
}

describe("Dashboard header branding assets", () => {
  it("bundles the approved mascot as a complete, decodable transparent PNG", async () => {
    const mascot = await readFile(new URL("../public/coinzilla-mark.png", import.meta.url));
    const { width, height } = decodePng(mascot);

    assert.equal(width, 128, "The optimized header mascot must be exported at 128px wide.");
    assert.equal(height, 128, "The optimized header mascot must be exported at 128px high.");
  });

  it("keeps the GitHub mark visible and legible in responsive navigation", async () => {
    const styles = await readFile(new URL("../src/app/app.css", import.meta.url), "utf8");

    assert.doesNotMatch(
      styles,
      /\.nav-icon\s*,\s*\.nav-icon-github\s*\{[^}]*display:\s*none/s,
      "The responsive navigation must not hide the GitHub mark with decorative text glyphs.",
    );
    assert.match(
      styles,
      /\.nav-icon-github\s*\{[^}]*width:\s*18px/s,
      "The GitHub mark must have at least an 18px width for clear recognition.",
    );
    assert.match(
      styles,
      /\.nav-icon-github\s*\{[^}]*height:\s*18px/s,
      "The GitHub mark must have at least an 18px height for clear recognition.",
    );
  });

  it("preserves an accessible name when responsive navigation hides visible labels", async () => {
    const template = await readFile(new URL("../src/app/app.html", import.meta.url), "utf8");
    const navigationButton = template.match(/<button[^>]*class="nav-item"[^>]*>/)?.[0];

    assert.ok(navigationButton, "Dashboard navigation must render a button element.");
    assert.match(
      navigationButton,
      /\[attr\.aria-label\]="item\.label"/,
      "Icon-only responsive navigation buttons must retain their visible label as an accessible name.",
    );
  });
});
