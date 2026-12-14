import assert from "node:assert/strict";
import test from "node:test";

import {
  createHarvesterArchiveDirectoryName,
  formatBytes,
  validateArchiveRemote,
} from "./archive-metadata.js";

const archiveId = "123e4567-e89b-42d3-a456-426614174000";
const createdAt = "2026-11-22T18:30:00.123Z";

test("validates only HTTPS GitHub repository remotes", () => {
  assert.equal(validateArchiveRemote("https://github.com/coinzilla/archive.git"), "https://github.com/coinzilla/archive.git");
  assert.equal(validateArchiveRemote("https://github.com/coinzilla/archive/"), "https://github.com/coinzilla/archive/");
  for (const remote of ["", " https://github.com/coinzilla/archive", "http://github.com/coinzilla/archive", "https://example.com/coinzilla/archive", "https://github.com/coinzilla/archive?token=x"]) {
    assert.throws(() => validateArchiveRemote(remote), TypeError, `unsupported archive remote must be rejected: ${remote}`);
  }
});

test("formats archive byte counts with the existing unit and precision rules", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(1023), "1023 B");
  assert.equal(formatBytes(1024), "1.0 KB");
  assert.equal(formatBytes(1024 * 1024), "1.0 MB");
  assert.equal(formatBytes(1024 * 1024 * 1024), "1.00 GB");
});

test("builds stable archive directory names with an optional debug suffix", () => {
  assert.equal(
    createHarvesterArchiveDirectoryName({ createdAt, archiveId }),
    "2026-11-22T18-30-00Z_123e4567",
  );
  assert.equal(
    createHarvesterArchiveDirectoryName({ createdAt, archiveId, suffix: "_debug" }),
    "2026-11-22T18-30-00Z_123e4567_debug",
  );
});

test("rejects invalid archive timestamps and identifiers", () => {
  assert.throws(
    () => createHarvesterArchiveDirectoryName({ createdAt: "not-a-date", archiveId }),
    /valid UTC ISO timestamp/,
  );
  assert.throws(
    () => createHarvesterArchiveDirectoryName({ createdAt, archiveId: "not-a-uuid" }),
    /valid UUID/,
  );
});
