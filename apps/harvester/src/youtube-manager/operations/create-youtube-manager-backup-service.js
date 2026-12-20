import { randomUUID } from "node:crypto"
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises"
import { basename, join, resolve } from "node:path"
import { tmpdir } from "node:os"

const BACKUP_FORMAT = "coinzilla-youtube-manager-encrypted-backup"
const BACKUP_PREFIX = "youtube-manager-"
const DEFAULT_RETENTION_COUNT = 7
const DEFAULT_INTERVAL_MS = 24 * 60 * 60 * 1_000

function validateOptions({ database, cipher, backupDirectory, retentionCount, intervalMs, onError }) {
  if (!database || typeof database.backup !== "function") {
    throw new TypeError("The dedicated YouTube SQLite database backup API is required.")
  }
  if (!cipher || typeof cipher.encrypt !== "function" || typeof cipher.decrypt !== "function") {
    throw new TypeError("A deployment-managed backup encryption key ring is required.")
  }
  if (typeof backupDirectory !== "string" || backupDirectory.trim() === "") {
    throw new TypeError("A backup directory is required.")
  }
  if (!Number.isSafeInteger(retentionCount) || retentionCount < 1 || retentionCount > 90) {
    throw new TypeError("Backup retention must be between 1 and 90 files.")
  }
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 60_000) {
    throw new TypeError("The backup interval must be at least one minute.")
  }
  if (typeof onError !== "function") {throw new TypeError("onError must be a function.")}
}

function backupAssociatedData({ filename }) {
  return `youtube-manager:database-backup:${filename}`
}

async function pruneBackups({ backupDirectory, retentionCount }) {
  const entries = await readdir(backupDirectory, { withFileTypes: true })
  const backups = entries
    .filter((entry) => entry.isFile()
      && entry.name.startsWith(BACKUP_PREFIX)
      && entry.name.endsWith(".sqlite.enc"))
    .map((entry) => entry.name)
    .sort()
    .reverse()
  for (const filename of backups.slice(retentionCount)) {
    await rm(join(backupDirectory, filename), { force: true })
  }
}

async function writeEncryptedBackup({ database, cipher, directory, filename }) {
  const snapshotDirectory = await mkdtemp(join(tmpdir(), "youtube-manager-backup-"))
  const snapshotPath = join(snapshotDirectory, "snapshot.sqlite")
  const temporaryEnvelopePath = join(directory, `.${filename}.tmp`)
  const destinationPath = join(directory, filename)
  try {
    await database.backup({ destination: snapshotPath })
    const snapshot = await readFile(snapshotPath)
    const envelope = cipher.encrypt({
      plaintext: snapshot.toString("base64"),
      associatedData: backupAssociatedData({ filename }),
    })
    const payload = JSON.stringify({
      format: BACKUP_FORMAT,
      version: 1,
      filename,
      createdAt: new Date().toISOString(),
      ...envelope,
    })
    await writeFile(temporaryEnvelopePath, payload, { flag: "wx",
mode: 0o600 })
    await rename(temporaryEnvelopePath, destinationPath)
    await chmod(destinationPath, 0o600)
    return envelope
  } finally {
    await rm(snapshotDirectory, { recursive: true,
force: true })
    await rm(temporaryEnvelopePath, { force: true })
  }
}

function createBackupRunner({ database, cipher, directory, retentionCount }) {
  let backupSequence = 0
  return async function performBackup() {
    await mkdir(directory, { recursive: true,
mode: 0o700 })
    await chmod(directory, 0o700)
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-")
    backupSequence += 1
    const sequence = String(backupSequence).padStart(6, "0")
    const filename = `${BACKUP_PREFIX}${timestamp}-${sequence}-${randomUUID()}.sqlite.enc`
    const envelope = await writeEncryptedBackup({ database,
cipher,
directory,
filename })
    await pruneBackups({ backupDirectory: directory,
retentionCount })
    return Object.freeze({
      filename,
      path: join(directory, filename),
      createdAt: new Date().toISOString(),
      keyVersion: envelope.keyVersion,
    })
  }
}

export async function restoreEncryptedDatabaseBackup({
  backupFilename,
  destinationFilename,
  cipher,
  restoreSqliteDatabase,
}) {
  if (!cipher || typeof cipher.decrypt !== "function") {
    throw new TypeError("A deployment-managed backup encryption key ring is required.")
  }
  if (typeof restoreSqliteDatabase !== "function") {
    throw new TypeError("The shared SQLite restore API is required.")
  }
  const sourcePath = resolve(backupFilename)
  const destinationPath = resolve(destinationFilename)
  const filename = basename(sourcePath)
  const payload = JSON.parse(await readFile(sourcePath, "utf8"))
  if (payload?.format !== BACKUP_FORMAT || payload?.version !== 1 || payload?.filename !== filename) {
    throw new TypeError("The encrypted YouTube Manager backup format is invalid.")
  }
  const plaintext = cipher.decrypt({
    envelope: payload,
    associatedData: backupAssociatedData({ filename }),
  })
  const snapshot = Buffer.from(plaintext, "base64")
  const hasSqliteHeader = snapshot.length >= 16
    && snapshot.subarray(0, 15).toString("ascii") === "SQLite format 3"
    && snapshot[15] === 0
  if (!hasSqliteHeader) {throw new TypeError("The decrypted backup is not a SQLite database.")}
  const restoreDirectory = await mkdtemp(join(tmpdir(), "youtube-manager-restore-"))
  const temporarySnapshotPath = join(restoreDirectory, "restore.sqlite")
  try {
    await chmod(restoreDirectory, 0o700)
    await writeFile(temporarySnapshotPath, snapshot, { flag: "wx",
mode: 0o600 })
    await restoreSqliteDatabase({
      backupFilename: temporarySnapshotPath,
      filename: destinationPath,
    })
    return destinationPath
  } finally {
    await rm(restoreDirectory, { recursive: true,
force: true })
  }
}

function reportBackupFailure({ onError, error }) {
  try {
    onError(error)
  } catch {
    // A reporting callback must not stop future scheduled backups.
  }
}

/**
 * Schedule encrypted, WAL-aware database backups with bounded retention.
 *
 * @param {{ database: object, cipher: object, backupDirectory: string, retentionCount?: number, intervalMs?: number, onError?: (error: unknown) => void }} options
 */
export function createYoutubeManagerBackupService({
  database,
  cipher,
  backupDirectory,
  retentionCount = DEFAULT_RETENTION_COUNT,
  intervalMs = DEFAULT_INTERVAL_MS,
  onError = () => {},
}) {
  validateOptions({ database,
cipher,
backupDirectory,
retentionCount,
intervalMs,
onError })
  const directory = resolve(backupDirectory)
  const performBackup = createBackupRunner({ database,
cipher,
directory,
retentionCount })
  let timer = null
  let activeBackup = null

  function backupNow() {
    if (activeBackup) {return activeBackup}
    activeBackup = performBackup().finally(() => {
      activeBackup = null
    })
    return activeBackup
  }

  function start() {
    if (timer) {return false}
    timer = setInterval(() => {
      void backupNow().catch((error) => reportBackupFailure({ onError,
error }))
    }, intervalMs)
    timer.unref?.()
    return true
  }

  async function stop() {
    if (timer) {clearInterval(timer)}
    timer = null
    if (activeBackup) {await activeBackup}
  }

  return Object.freeze({ backupNow,
start,
stop })
}
