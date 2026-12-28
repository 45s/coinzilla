import { randomUUID } from "node:crypto"
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  stat,
  writeFile,
} from "node:fs/promises"
import { createReadStream, createWriteStream } from "node:fs"
import { finished, pipeline } from "node:stream/promises"
import { createInterface } from "node:readline"
import { createGzip } from "node:zlib"
import path from "node:path"
import os from "node:os"
import { fileURLToPath } from "node:url"
import { resolveOperationalStateDirectory } from "../../src/operational-state/infrastructure/resolve-directory.js"
import { assertHarvesterProcessStopped } from "../assert-harvester-process-stopped.js"
import { assertRealDirectory, copyRegularTree, createArchiveFileEntries, getTreeSize, listRegularFiles, readRegularJsonFile, verifyArchiveFiles } from "../archive-files.js"
import { publishHarvesterArchive } from "../archive-publishing.js"
import { readRecoveryFactsCheckpoint } from "../archive-recovery-facts.js"
import { createHarvesterArchiveCliIdentity } from "../archive-cli-identity.js"
import { assertPathsDoNotOverlap } from "../archive-paths.js"
import { runArchiveGit } from "../archive-git.js"
import {
  UUID_PATTERN,
  createHarvesterArchiveDirectoryName,
  formatBytes,
  validateArchiveRemote,
} from "../archive-metadata.js"


export const PACKAGE_DIRECTORY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")

export const SOURCE_DIRECTORIES = Object.freeze(["logs", "data", "recovery-facts"])

export const EXCLUDED_ARCHIVE_PATHS = Object.freeze(["data/production", "logs/cumulative/terminal.log"])

export const reportProgress = (...parameters) => {
  const [onProgress, message] = parameters
  onProgress?.(message)
}

export { randomUUID, lstat, mkdir, readFile, readdir, stat, writeFile, createReadStream, createWriteStream, finished, pipeline, createInterface, createGzip, path, os, fileURLToPath, resolveOperationalStateDirectory, assertHarvesterProcessStopped, assertRealDirectory, copyRegularTree, createArchiveFileEntries, getTreeSize, listRegularFiles, readRegularJsonFile, verifyArchiveFiles, publishHarvesterArchive, readRecoveryFactsCheckpoint, createHarvesterArchiveCliIdentity, assertPathsDoNotOverlap, runArchiveGit, UUID_PATTERN, createHarvesterArchiveDirectoryName, formatBytes, validateArchiveRemote }
