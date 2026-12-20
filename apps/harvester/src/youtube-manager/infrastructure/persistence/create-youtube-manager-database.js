import { chmod, lstat, mkdir, realpath } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { createSqliteDatabase } from "@coinzilla/db"

const DEFAULT_DATABASE_FILENAME = fileURLToPath(
  new URL("../../../../data/youtube-manager/youtube-manager.db", import.meta.url),
)

function resolveDatabaseFilename({ env } = {}) {
  const configuredFilename = env.YOUTUBE_MANAGER_DATABASE_PATH
  if (configuredFilename === undefined) {
    return env.NODE_ENV === "test" ? ":memory:" : DEFAULT_DATABASE_FILENAME
  }
  if (typeof configuredFilename !== "string" || configuredFilename.trim() !== configuredFilename
    || configuredFilename === "" || configuredFilename.includes("\0")) {
    throw new TypeError("YOUTUBE_MANAGER_DATABASE_PATH must be a non-empty absolute path.")
  }
  if (configuredFilename === ":memory:") {
    if (env.NODE_ENV !== "test") {
      throw new TypeError("YOUTUBE_MANAGER_DATABASE_PATH=:memory: is allowed only in tests.")
    }
    return configuredFilename
  }
  if (!path.isAbsolute(configuredFilename)) {
    throw new TypeError("YOUTUBE_MANAGER_DATABASE_PATH must be an absolute path.")
  }
  const filename = path.resolve(configuredFilename)
  if (path.parse(filename).root === filename) {
    throw new TypeError("YOUTUBE_MANAGER_DATABASE_PATH must not be a filesystem root.")
  }
  return filename
}

async function prepareDatabaseDirectory({ filename } = {}) {
  const directory = path.dirname(filename)
  await mkdir(directory, {
    recursive: true,
    mode: 0o700,
  })
  const canonicalDirectory = await realpath(directory)
  const canonicalFilename = path.join(canonicalDirectory, path.basename(filename))
  const pathsMatch = process.platform === "win32"
    ? canonicalFilename.toLowerCase() === filename.toLowerCase()
    : canonicalFilename === filename
  if (!pathsMatch) {
    throw new TypeError("YouTube Manager database directory must not resolve through a symbolic link.")
  }
  try {
    const stats = await lstat(filename)
    if (stats.isSymbolicLink() || !stats.isFile()) {
      throw new TypeError("YouTube Manager database must be a regular file, not a symbolic link.")
    }
  } catch (error) {
    if (error?.code !== "ENOENT") {
      throw error
    }
  }
  if (process.platform !== "win32") {
    await chmod(directory, 0o700)
  }
}

/**
 * Open YouTube Manager's dedicated SQLite database. This connection is owned
 * and closed by the YouTube feature; it is never shared with trading history.
 *
 * @param {{ env?: Record<string, unknown> }} [options]
 * @returns {Promise<ReturnType<typeof createSqliteDatabase>>}
 */
export async function createYoutubeManagerDatabase({ env = process.env } = {}) {
  if (!env || typeof env !== "object" || Array.isArray(env)) {
    throw new TypeError("YouTube Manager database environment must be an object.")
  }
  const filename = resolveDatabaseFilename({ env })
  if (filename !== ":memory:") {
    await prepareDatabaseDirectory({ filename })
  }
  const database = createSqliteDatabase({
    filename,
    timeout: 5_000,
  })
  try {
    await database.connect()
    if (filename !== ":memory:" && process.platform !== "win32") {
      await chmod(filename, 0o600)
    }
    return database
  } catch (error) {
    try {
      await database.close()
    } catch (closeError) {
      throw new AggregateError(
        [error, closeError],
        "YouTube Manager SQLite startup and connection cleanup both failed",
        { cause: closeError },
      )
    }
    throw error
  }
}
