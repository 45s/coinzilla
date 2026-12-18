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

function readPngChunk({ png, offset }) {
  assert.ok(
    offset + 12 <= png.length,
    "Every PNG chunk must include its length, type, and CRC fields.",
  );

  const length = png.readUInt32BE(offset);
  const type = png.toString("ascii", offset + 4, offset + 8);
  const nextOffset = offset + 12 + length;

  assert.ok(
    nextOffset <= png.length,
    `PNG ${type} chunk must not extend beyond the end of the mascot asset.`,
  );

  const data = png.subarray(offset + 8, offset + 8 + length);
  const expectedCrc = png.readUInt32BE(offset + 8 + length);
  const actualCrc = crc32(png.subarray(offset + 4, offset + 8 + length));

  assert.equal(
    actualCrc,
    expectedCrc,
    `PNG ${type} chunk must have a valid CRC so browsers can decode the mascot reliably.`,
  );

  return {
    type,
    data,
    length,
    nextOffset,
  };
}

function readPngChunks({ png }) {
  const chunks = [];
  const imageData = [];
  let offset = PNG_SIGNATURE.length;
  let ended = false;

  while (offset < png.length) {
    const chunk = readPngChunk({
      png,
      offset,
    });
    chunks.push(chunk);

    if (chunk.type === "IDAT") {
      imageData.push(chunk.data);
    }

    offset = chunk.nextOffset;

    if (chunk.type === "IEND") {
      assert.equal(chunk.length, 0, "The PNG IEND chunk must have an empty payload.");
      ended = true;
      break;
    }
  }

  assert.ok(ended, "The mascot PNG must contain a complete IEND chunk.");
  assert.equal(offset, png.length, "The mascot PNG must not contain truncated or trailing bytes.");

  return {
    chunks,
    imageData,
  };
}

function readPngHeader({ chunks, imageData }) {
  const [header] = chunks;

  assert.equal(header?.type, "IHDR", "The first PNG chunk must define the image header.");
  assert.equal(header.data.length, 13, "The PNG IHDR chunk must contain all 13 required bytes.");
  assert.ok(imageData.length > 0, "The mascot PNG must contain at least one image-data chunk.");

  const width = header.data.readUInt32BE(0);
  const height = header.data.readUInt32BE(4);
  const [bitDepth, colorType] = header.data.subarray(8, 10);
  const interlaceMethod = header.data.at(12);
  const palette = chunks.find((chunk) => chunk.type === "PLTE")?.data;
  const transparency = chunks.find((chunk) => chunk.type === "tRNS")?.data;

  assert.ok(width > 0 && height > 0, "The mascot PNG must declare non-zero image dimensions.");
  assert.equal(bitDepth, 8, "The mascot PNG must use the supported 8-bit channel depth.");
  assert.equal(colorType, 3, "The optimized mascot PNG must use indexed-color pixels.");
  assert.equal(interlaceMethod, 0, "The mascot PNG must use the supported non-interlaced layout.");
  assert.ok(
    palette && palette.length > 0 && palette.length % 3 === 0,
    "The indexed PNG must contain a complete RGB palette.",
  );
  assert.ok(
    transparency && transparency.includes(0),
    "The mascot PNG palette must retain fully transparent background pixels.",
  );

  return {
    width,
    height,
    paletteEntries: palette.length / 3,
  };
}

function paethPredictor({ left, up, upperLeft }) {
  const estimate = left + up - upperLeft;
  const leftDistance = Math.abs(estimate - left);
  const upDistance = Math.abs(estimate - up);
  const upperLeftDistance = Math.abs(estimate - upperLeft);

  if (leftDistance <= upDistance && leftDistance <= upperLeftDistance) {
    return left;
  }

  if (upDistance <= upperLeftDistance) {
    return up;
  }

  return upperLeft;
}

function filterPredictor({ filter, left, up, upperLeft }) {
  if (filter === 1) {
    return left;
  }

  if (filter === 2) {
    return up;
  }

  if (filter === 3) {
    return Math.floor((left + up) / 2);
  }

  if (filter === 4) {
    return paethPredictor({
      left,
      up,
      upperLeft,
    });
  }

  return 0;
}

function unfilterIndexedRow({ filter, filteredRow, previousRow, paletteEntries, rowNumber }) {
  const currentRow = new Uint8Array(filteredRow.length);

  for (let column = 0; column < filteredRow.length; column += 1) {
    const left = column > 0 ? currentRow.at(column - 1) : 0;
    const up = previousRow.at(column);
    const upperLeft = column > 0 ? previousRow.at(column - 1) : 0;
    const predictor = filterPredictor({
      filter,
      left,
      up,
      upperLeft,
    });
    currentRow[column] = (filteredRow.at(column) + predictor) & 0xff;

    assert.ok(
      currentRow[column] < paletteEntries,
      `PNG scanline ${rowNumber} pixel ${column + 1} must reference an existing palette entry.`,
    );
  }

  return currentRow;
}

function validateIndexedScanlines({ decodedPixels, width, height, paletteEntries }) {
  let previousRow = new Uint8Array(width);

  for (let row = 0; row < height; row += 1) {
    const rowOffset = row * (1 + width);
    const filter = decodedPixels.at(rowOffset);

    assert.ok(
      filter <= 4,
      `PNG scanline ${row + 1} must use a valid filter type from 0 through 4.`,
    );

    const filteredRow = decodedPixels.subarray(rowOffset + 1, rowOffset + 1 + width);
    previousRow = unfilterIndexedRow({
      filter,
      filteredRow,
      previousRow,
      paletteEntries,
      rowNumber: row + 1,
    });
  }
}

function decodePng({ mascot }) {
  assert.ok(
    mascot.subarray(0, 8).equals(PNG_SIGNATURE),
    "The local mascot asset must start with the complete PNG signature.",
  );

  const { chunks, imageData } = readPngChunks({
    png: mascot,
  });
  const { width, height, paletteEntries } = readPngHeader({
    chunks,
    imageData,
  });
  const decodedPixels = inflateSync(Buffer.concat(imageData));
  const expectedScanlineBytes = height * (1 + width);

  assert.equal(
    decodedPixels.length,
    expectedScanlineBytes,
    "The complete PNG image-data stream must decompress to every indexed-color scanline.",
  );

  validateIndexedScanlines({
    decodedPixels,
    width,
    height,
    paletteEntries,
  });

  return {
    width,
    height,
  };
}

describe("Dashboard header branding assets", () => {
  it("bundles the approved mascot in a GitHub-previewable SVG with a complete transparent PNG payload", async () => {
    const mascot = await readFile(new URL("../public/coinzilla-mark.svg", import.meta.url), "utf8");
    const embeddedPng = mascot.match(/href="data:image\/png;base64,([A-Za-z0-9+/=]+)"/)?.[1];

    assert.match(mascot, /^<svg\\s/, "The mascot asset must be a text-based SVG so GitHub can preview the changed file.");
    assert.ok(embeddedPng, "The SVG must embed the approved transparent mascot rather than reference a missing external image.");
    const { width, height } = decodePng({ mascot: Buffer.from(embeddedPng, "base64") });

    assert.equal(width, 128, "The embedded header mascot must retain its approved 128px width.");
    assert.equal(height, 128, "The embedded header mascot must retain its approved 128px height.");
  });

  it("loads the mascot from a base-relative URL with intrinsic dimensions", async () => {
    const template = await readFile(new URL("../src/app/app.html", import.meta.url), "utf8");
    const brandImage = template.match(/<img[^>]*class="brand-mascot"[^>]*>/)?.[0];

    assert.ok(brandImage, "Dashboard header must render the mascot image.");
    assert.match(brandImage, /src="\/coinzilla-mark\.png"/);
    assert.match(brandImage, /width="38"/);
    assert.match(brandImage, /height="38"/);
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
