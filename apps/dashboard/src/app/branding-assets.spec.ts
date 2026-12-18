import { Buffer } from 'node:buffer';
import { readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

describe('Dashboard header branding assets', () => {
  it('bundles the approved mascot as a valid transparent PNG', async () => {
    const mascot = await readFile(new URL('../../public/coinzilla-mark.png', import.meta.url));

    expect(
      mascot.subarray(0, 8).toString('hex'),
      'The local mascot asset must contain the PNG file signature rather than arbitrary or corrupted bytes.',
    ).toBe('89504e470d0a1a0a');
    expect(
      mascot.readUInt32BE(16),
      'The mascot PNG must declare a non-zero image width.',
    ).toBeGreaterThan(0);
    expect(
      mascot.readUInt32BE(20),
      'The mascot PNG must declare a non-zero image height.',
    ).toBeGreaterThan(0);

    const colorType = mascot[25];
    const hasAlphaChannel = colorType === 4 || colorType === 6;
    const hasPaletteTransparency = mascot.includes(Buffer.from('tRNS'));

    expect(
      hasAlphaChannel || hasPaletteTransparency,
      'The mascot asset must retain transparency so it blends into both Dashboard themes.',
    ).toBe(true);
  });

  it('keeps the GitHub mark visible and legible in responsive navigation', async () => {
    const styles = await readFile(new URL('./app.css', import.meta.url), 'utf8');

    expect(
      styles,
      'The responsive navigation must not hide the GitHub mark together with decorative text glyphs.',
    ).not.toMatch(/\.nav-icon\s*,\s*\.nav-icon-github\s*\{[^}]*display:\s*none/s);
    expect(
      styles,
      'The GitHub mark must have at least an 18px width for clear recognition.',
    ).toMatch(/\.nav-icon-github\s*\{[^}]*width:\s*18px/s);
    expect(
      styles,
      'The GitHub mark must have at least an 18px height for clear recognition.',
    ).toMatch(/\.nav-icon-github\s*\{[^}]*height:\s*18px/s);
  });
});
