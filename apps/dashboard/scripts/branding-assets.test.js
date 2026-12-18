import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

describe("Dashboard header branding assets", () => {
  it("bundles the approved mascot as a valid transparent PNG", async () => {
    const mascot = await readFile(new URL("../public/coinzilla-mark.png", import.meta.url));

    assert.deepEqual(
      Array.from(mascot.subarray(0, 8)),
      [137, 80, 78, 71, 13, 10, 26, 10],
      "The local mascot asset must contain the PNG signature rather than corrupted or arbitrary bytes.",
    );
    assert.ok(
      mascot.readUInt32BE(16) > 0,
      "The mascot PNG must declare a non-zero image width.",
    );
    assert.ok(
      mascot.readUInt32BE(20) > 0,
      "The mascot PNG must declare a non-zero image height.",
    );

    const [colorType] = mascot.subarray(25, 26);
    const hasAlphaChannel = colorType === 4 || colorType === 6;
    const hasPaletteTransparency = mascot.includes(Buffer.from("tRNS"));

    assert.ok(
      hasAlphaChannel || hasPaletteTransparency,
      "The mascot asset must retain transparency so it blends into both Dashboard themes.",
    );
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
});
