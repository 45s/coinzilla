import assert from "node:assert/strict"
import test from "node:test"

import {
  createHarvesterArchiveDirectoryName,
  formatBytes,
  validateArchiveRemote,
} from "./archive-metadata.js"

const archiveId = "123e4567-e89b-42d3-a456-426614174000"
const createdAt = "2026-11-22T18:30:00.123Z"

test("validates only HTTPS GitHub repository remotes", () => {
  assert.equal(validateArchiveRemote("https://github.com/coinzilla/archive.git"), "https://github.com/coinzilla/archive.git", "a supported .git remote must be returned unchanged")
  assert.equal(validateArchiveRemote("https://github.com/coinzilla/archive/"), "https://github.com/coinzilla/archive/", "a supported trailing-slash remote must be returned unchanged")
  for (const remote of ["", " https://github.com/coinzilla/archive", "http://github.com/coinzilla/archive", "https://example.com/coinzilla/archive", "https://github.com/coinzilla/archive?token=x"]) {
    assert.throws(() => validateArchiveRemote(remote), TypeError, `unsupported archive remote must be rejected: ${remote}`)
  }
})

test("formats archive byte counts with the existing unit and precision rules", () => {
  assert.equal(formatBytes(0), "0 B", "zero bytes must remain a byte count")
  assert.equal(formatBytes(1023), "1023 B", "values below one kibibyte must use bytes")
  assert.equal(formatBytes(1024), "1.0 KB", "one kibibyte must use one decimal place")
  assert.equal(formatBytes(1024 * 1024), "1.0 MB", "one mebibyte must use one decimal place")
  assert.equal(formatBytes(1024 * 1024 * 1024), "1.00 GB", "one gibibyte must use two decimal places")
})

test("builds stable archive directory names with an optional debug suffix", () => {
  assert.equal(
    createHarvesterArchiveDirectoryName({
      createdAt,
      archiveId,
    }),
    "2026-11-22T18-30-00Z_123e4567",
    "the default archive name must omit a workflow suffix",
  )
  assert.equal(
    createHarvesterArchiveDirectoryName({
      createdAt,
      archiveId,
      suffix: "_debug",
    }),
    "2026-11-22T18-30-00Z_123e4567_debug",
    "debug archive names must retain the explicit debug suffix",
  )
})

test("rejects invalid archive timestamps and identifiers", () => {
  assert.throws(
    () => createHarvesterArchiveDirectoryName({
      createdAt: "not-a-date",
      archiveId,
    }),
    /valid UTC ISO timestamp/,
    "non-canonical timestamps must be rejected",
  )
  assert.throws(
    () => createHarvesterArchiveDirectoryName({
      createdAt,
      archiveId: "not-a-uuid",
    }),
    /valid UUID/,
    "invalid archive identifiers must be rejected",
  )
})
