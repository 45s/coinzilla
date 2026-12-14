import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readdir, stat } from "node:fs/promises";
import path from "node:path";

/**
 * Require an actual directory rather than a symlink or another filesystem object.
 *
 * @param {string} directory
 * @returns {Promise<void>}
 */
export async function assertRealDirectory(directory) {
  const directoryStats = await lstat(directory);
  if (directoryStats.isSymbolicLink() || !directoryStats.isDirectory()) {
    throw new Error(`Expected a real directory, not a symbolic link: ${directory}`);
  }
}

/**
 * List regular files recursively, rejecting symlinks and special filesystem entries.
 *
 * @param {{directory: string, relative?: string}} options
 * @returns {Promise<string[]>} Sorted, portable relative paths.
 */
export async function listRegularFiles({ directory, relative = "" } = {}) {
  const current = relative ? path.join(directory, relative) : directory;
  const entries = await readdir(current, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const childRelative = relative ? path.join(relative, entry.name) : entry.name;
    const filename = path.join(directory, childRelative);
    const fileStats = await lstat(filename);
    if (fileStats.isSymbolicLink()) {
      throw new Error(`Archive contains a symbolic link: ${filename}`);
    }
    if (fileStats.isDirectory()) {
      files.push(...await listRegularFiles({
        directory,
        relative: childRelative,
      }));
    } else if (fileStats.isFile()) {
      files.push(childRelative.split(path.sep).join("/"));
    } else {
      throw new Error(`Archive contains a non-regular file: ${filename}`);
    }
  }
  return files.sort();
}

/**
 * Inventory a regular archive tree and calculate its total byte size.
 *
 * @param {string} directory
 * @returns {Promise<{files: string[], totalBytes: number}>}
 */
export async function getTreeSize(directory) {
  const files = await listRegularFiles({ directory });
  let totalBytes = 0;
  for (const relativePath of files) {
    totalBytes += (await stat(path.join(directory, relativePath))).size;
  }
  return {
    files,
    totalBytes,
  };
}

/**
 * Calculate a SHA-256 digest by streaming a file rather than buffering it whole.
 *
 * @param {string} filename
 * @returns {Promise<string>}
 */
export async function sha256File(filename) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filename)) {
    hash.update(chunk);
  }
  return hash.digest("hex");
}
