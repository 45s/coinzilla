import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"

import {
  assertRealDirectory,
  copyRegularTree,
  createArchiveFileEntries,
  getTreeSize,
  listRegularFiles,
  readRegularJsonFile,
  sha256File,
  verifyArchiveFiles,
} from "./archive-files.js"

async function withDirectory(callback) {
  const directory = await mkdtemp(path.join(tmpdir(), "harvester-archive-files-"))
  try {
    await callback(directory)
  } finally {
    await rm(directory, {
      recursive: true,
      force: true,
    })
  }
}

test("lists regular archive files recursively in stable relative-path order", async () => {
  await withDirectory(async (directory) => {
    await mkdir(path.join(directory, "nested"))
    await writeFile(path.join(directory, "z.log"), "123")
    await writeFile(path.join(directory, "nested", "a.log"), "12")

    assert.deepEqual(
      await listRegularFiles({ directory }),
      ["nested/a.log", "z.log"],
      "archive inventory must be sorted and use portable relative paths",
    )
  })
})

test("rejects symbolic links instead of following them into an archive", async () => {
  await withDirectory(async (directory) => {
    const target = path.join(directory, "target.log")
    await writeFile(target, "secret")
    await symlink(target, path.join(directory, "linked.log"))

    await assert.rejects(
      listRegularFiles({ directory }),
      /symbolic link/,
      "archive inventory must reject symbolic links",
    )
  })
})

test("requires a real directory and rejects files and symbolic links", async () => {
  await withDirectory(async (directory) => {
    const file = path.join(directory, "file.log")
    const link = path.join(directory, "directory-link")
    await writeFile(file, "data")
    await symlink(directory, link)

    await assert.doesNotReject(
      assertRealDirectory(directory),
      "a real directory must be accepted",
    )
    await assert.rejects(
      assertRealDirectory(file),
      /real directory/,
      "regular files must not be accepted as archive directories",
    )
    await assert.rejects(
      assertRealDirectory(link),
      /real directory/,
      "symbolic links must not be accepted as archive directories",
    )
  })
})

test("reports the sorted file inventory and total bytes for a tree", async () => {
  await withDirectory(async (directory) => {
    await mkdir(path.join(directory, "nested"))
    await writeFile(path.join(directory, "b.log"), "123")
    await writeFile(path.join(directory, "nested", "a.log"), "12")

    assert.deepEqual(
      await getTreeSize({ directory }),
      {
        files: ["b.log", "nested/a.log"],
        totalBytes: 5,
      },
      "tree size must include each regular file exactly once",
    )
  })
})

test("hashes complete file contents with SHA-256", async () => {
  await withDirectory(async (directory) => {
    const filename = path.join(directory, "evidence.log")
    await writeFile(filename, "archive evidence")

    assert.equal(
      await sha256File(filename),
      createHash("sha256").update("archive evidence").digest("hex"),
      "archive file hashes must cover the complete file contents",
    )
  })
})


test("copies regular trees and reports portable paths and byte sizes", async () => {
  await withDirectory(async (directory) => {
    const source = path.join(directory, "source")
    const destination = path.join(directory, "destination")
    await mkdir(path.join(source, "nested"), {
      recursive: true,
    })
    await writeFile(path.join(source, "nested", "a.log"), "hello")
    const copied = []
    await copyRegularTree({
      sourceDirectory: source,
      destinationDirectory: destination,
      onFileCopied: (entry) => copied.push(entry),
    })
    assert.equal(await readFile(path.join(destination, "nested", "a.log"), "utf8"), "hello")
    assert.deepEqual(copied, [{
      relativePath: "nested/a.log",
      size: 5,
    }])
  })
})

test("regular tree copy rejects symbolic links and special entries", async () => {
  await withDirectory(async (directory) => {
    const source = path.join(directory, "source")
    await mkdir(source)
    await writeFile(path.join(directory, "outside"), "secret")
    await symlink(path.join(directory, "outside"), path.join(source, "linked"))
    await assert.rejects(
      copyRegularTree({
        sourceDirectory: source,
        destinationDirectory: path.join(directory, "destination"),
      }),
      /symbolic link/,
    )
  })
})

test("regular JSON reader returns null for symlinks and parses regular files", async () => {
  await withDirectory(async (directory) => {
    const filename = path.join(directory, "evidence.json")
    await writeFile(filename, JSON.stringify({ safe: true }))
    assert.deepEqual(await readRegularJsonFile(filename), { safe: true })
    const linked = path.join(directory, "linked.json")
    await symlink(filename, linked)
    assert.equal(await readRegularJsonFile(linked), null)
  })
})

test("shared manifest entry creation records hashes, provenance and progress", async () => {
  await withDirectory(async (directory) => {
    await writeFile(path.join(directory, "evidence.log"), "1234")
    const progress = []
    const entries = await createArchiveFileEntries({
      directory,
      artifactProvenance: [{
        archivePath: "evidence.log",
        sourcePath: "logs/source.log",
      }],
      onFileHashed: (entry) => progress.push(entry),
    })
    assert.deepEqual(entries, [{
      path: "evidence.log",
      size: 4,
      sha256: createHash("sha256").update("1234").digest("hex"),
      sourcePath: "logs/source.log",
    }])
    assert.equal(progress[0].totalBytes, 4)
    assert.equal(progress[0].completedFiles, 1)
  })
})

test("shared archive verification rejects inventory and checksum mismatches", async () => {
  await withDirectory(async (directory) => {
    await writeFile(path.join(directory, "evidence.log"), "1234")
    const manifest = {
      files: [{
        path: "evidence.log",
        size: 4,
        sha256: createHash("sha256").update("1234").digest("hex"),
      }],
    }
    await assert.doesNotReject(verifyArchiveFiles({
      directory,
      manifest,
    }))
    await assert.rejects(
      verifyArchiveFiles({
        directory,
        manifest: {
          files: [],
        },
      }),
      /inventory/,
    )
    await assert.rejects(
      verifyArchiveFiles({
        directory,
        manifest: {
          files: [{
            ...manifest.files[0],
            sha256: "0".repeat(64),
          }],
        },
      }),
      /checksum or size/,
    )
  })
})


async function createFilteredArchiveTreeFixture(directory) {
  const source = path.join(directory, "source")
  const destination = path.join(directory, "destination")
  await mkdir(path.join(source, "production"), { recursive: true })
  await mkdir(path.join(source, "testnet"), { recursive: true })
  await mkdir(path.join(source, "nested", "production"), { recursive: true })
  await writeFile(path.join(source, "production", "private.db"), "must not copy")
  await writeFile(path.join(directory, "outside"), "outside target")
  await symlink(path.join(directory, "outside"), path.join(source, "production", "linked.db"))
  await writeFile(path.join(source, "testnet", "trades.db"), "safe")
  await writeFile(path.join(source, "nested", "production", "ordinary.txt"), "nested")
  return {
    source,
    destination,
    includeEntry: ({ relativePath }) => relativePath !== "production",
    expectedFiles: ["nested/production/ordinary.txt", "testnet/trades.db"],
    expectedBytes: Buffer.byteLength("nested") + Buffer.byteLength("safe"),
  }
}

async function assertFilteredArchiveTreeContents({ source, destination, includeEntry, expectedFiles, expectedBytes } = {}) {
  assert.deepEqual(
    await listRegularFiles({
      directory: source,
      includeEntry,
    }),
    expectedFiles,
    "tree discovery must omit only entries rejected by the caller policy",
  )
  assert.deepEqual(
    await getTreeSize({
      directory: source,
      includeEntry,
    }),
    {
      files: expectedFiles,
      totalBytes: expectedBytes,
    },
    "tree sizing must use the same exclusion policy as tree discovery",
  )

  const copied = []
  await copyRegularTree({
    sourceDirectory: source,
    destinationDirectory: destination,
    includeEntry,
    onFileCopied: (entry) => copied.push(entry),
  })
  assert.deepEqual(
    copied.map(({ relativePath }) => relativePath).sort(),
    expectedFiles,
    "tree copying must report only files accepted by the shared exclusion policy",
  )
  assert.equal(
    await readFile(path.join(destination, "testnet", "trades.db"), "utf8"),
    "safe",
    "included regular files must retain their contents",
  )
  assert.equal(
    await readFile(path.join(destination, "nested", "production", "ordinary.txt"), "utf8"),
    "nested",
    "nested entries must remain included when the caller excludes only the root production directory",
  )
  await assert.rejects(
    readFile(path.join(destination, "production", "private.db")),
    { code: "ENOENT" },
    "excluded production evidence must not be copied",
  )
}

async function assertFilteredArchiveTreeSafety({ directory, source, includeEntry } = {}) {
  await symlink(path.join(directory, "outside"), path.join(source, "testnet", "linked.db"))
  await assert.rejects(
    getTreeSize({
      directory: source,
      includeEntry,
      entryContext: "DEV data",
    }),
    /Refusing to inspect a symbolic link in DEV data/,
    "included DEV-data symlinks must retain the existing inspection diagnostic",
  )
  await assert.rejects(
    copyRegularTree({
      sourceDirectory: source,
      destinationDirectory: path.join(directory, "unsafe-destination"),
      includeEntry,
      entryContext: "DEV data",
    }),
    /Refusing to archive a symbolic link in DEV data/,
    "included DEV-data symlinks must retain the existing copy diagnostic",
  )
}

test("shared archive tree utilities apply one caller-owned entry exclusion policy", async () => {
  await withDirectory(async (directory) => {
    const fixture = await createFilteredArchiveTreeFixture(directory)
    await assertFilteredArchiveTreeContents(fixture)
    await assertFilteredArchiveTreeSafety({
      directory,
      source: fixture.source,
      includeEntry: fixture.includeEntry,
    })
  })
})
