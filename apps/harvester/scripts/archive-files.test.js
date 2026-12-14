import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  assertRealDirectory,
  getTreeSize,
  listRegularFiles,
  sha256File,
} from "./archive-files.js";

async function withDirectory(callback) {
  const directory = await mkdtemp(path.join(tmpdir(), "harvester-archive-files-"));
  try {
    await callback(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("lists regular archive files recursively in stable relative-path order", async () => {
  await withDirectory(async (directory) => {
    await mkdir(path.join(directory, "nested"));
    await writeFile(path.join(directory, "z.log"), "123");
    await writeFile(path.join(directory, "nested", "a.log"), "12");

    assert.deepEqual(
      await listRegularFiles({ directory }),
      ["nested/a.log", "z.log"],
      "archive inventory must be sorted and use portable relative paths",
    );
  });
});

test("rejects symbolic links instead of following them into an archive", async () => {
  await withDirectory(async (directory) => {
    const target = path.join(directory, "target.log");
    await writeFile(target, "secret");
    await symlink(target, path.join(directory, "linked.log"));

    await assert.rejects(
      listRegularFiles({ directory }),
      /symbolic link/,
      "archive inventory must reject symbolic links",
    );
  });
});

test("requires a real directory and rejects files and symbolic links", async () => {
  await withDirectory(async (directory) => {
    const file = path.join(directory, "file.log");
    const link = path.join(directory, "directory-link");
    await writeFile(file, "data");
    await symlink(directory, link);

    await assert.doesNotReject(
      () => assertRealDirectory(directory),
      "a real directory must be accepted",
    );
    await assert.rejects(
      assertRealDirectory(file),
      /real directory/,
      "regular files must not be accepted as archive directories",
    );
    await assert.rejects(
      assertRealDirectory(link),
      /real directory/,
      "symbolic links must not be accepted as archive directories",
    );
  });
});

test("reports the sorted file inventory and total bytes for a tree", async () => {
  await withDirectory(async (directory) => {
    await mkdir(path.join(directory, "nested"));
    await writeFile(path.join(directory, "b.log"), "123");
    await writeFile(path.join(directory, "nested", "a.log"), "12");

    assert.deepEqual(
      await getTreeSize(directory),
      { files: ["nested/a.log", "b.log"], totalBytes: 5 },
      "tree size must include each regular file exactly once",
    );
  });
});

test("hashes complete file contents with SHA-256", async () => {
  await withDirectory(async (directory) => {
    const filename = path.join(directory, "evidence.log");
    await writeFile(filename, "archive evidence");

    assert.equal(
      await sha256File(filename),
      createHash("sha256").update("archive evidence").digest("hex"),
      "archive file hashes must cover the complete file contents",
    );
  });
});
