import { createHash, randomUUID } from "node:crypto"
import {
  lstat,
  link,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises"
import { createReadStream, createWriteStream } from "node:fs"
import { Readable, Writable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { createGzip, createGunzip } from "node:zlib"
import path from "node:path"
import os from "node:os"
import { fileURLToPath } from "node:url"
import { resolveOperationalStateDirectory } from "../../src/operational-state/infrastructure/resolve-directory.js"
import { isHarvesterProcessAlive } from "../../src/infrastructure/process-lock/acquire-harvester-process-lock.js"
import { assertRealDirectory, copyRegularTree, createArchiveFileEntries, getTreeSize, listRegularFiles, readRegularJsonFile, sha256File, verifyArchiveFiles } from "../archive-files.js"
import { publishHarvesterArchive } from "../archive-publishing.js"
import { readRecoveryFactsCheckpoint } from "../archive-recovery-facts.js"
import { createHarvesterArchiveCliIdentity } from "../archive-cli-identity.js"
import { assertPathsDoNotOverlap } from "../archive-paths.js"
import {
  UUID_PATTERN,
  createHarvesterArchiveDirectoryName,
  formatBytes,
} from "../archive-metadata.js"


export const PACKAGE_DIRECTORY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")

export const SOURCE_DIRECTORIES = Object.freeze(["logs", "recovery-facts"])

export const EXCLUDED_ARCHIVE_PATHS = Object.freeze(["data/** (all databases and backups)", "logs/cumulative/**"])

export const reportProgress = (...parameters) => {
  const [onProgress, message] = parameters
  onProgress?.(message)
}

export const ACTIVE_PROCESS_LOCK_START_TOLERANCE_MS = 30_000

export const LOG_STREAM_DEFINITIONS = Object.freeze([
  {
    key: "terminalLog",
    label: "TERMINAL LOG",
    pattern: /^terminal\.log(?:\.\d+)*$/i,
    requiredForPublication: false,
  },
  {
    key: "journal",
    label: "JOURNAL",
    pattern: /\.jsonl$/i,
    requiredForPublication: false,
  },
  {
    key: "harvesterLog",
    label: "HARVESTER LOG",
    pattern: /^harvester\.log(?:\.\d+)*$/i,
    requiredForPublication: true,
  },
  {
    key: "traceLog",
    label: "TRACE LOG",
    pattern: /^trace\.log(?:\.\d+)*$/i,
    requiredForPublication: true,
  },
])

export { createHash, randomUUID, lstat, link, mkdir, readFile, readdir, rename, rm, stat, writeFile, createReadStream, createWriteStream, Readable, Writable, pipeline, createGzip, createGunzip, path, os, fileURLToPath, resolveOperationalStateDirectory, isHarvesterProcessAlive, assertRealDirectory, copyRegularTree, createArchiveFileEntries, getTreeSize, listRegularFiles, readRegularJsonFile, sha256File, verifyArchiveFiles, publishHarvesterArchive, readRecoveryFactsCheckpoint, createHarvesterArchiveCliIdentity, assertPathsDoNotOverlap, UUID_PATTERN, createHarvesterArchiveDirectoryName, formatBytes }
