import { createSqliteDatabase } from "@coinzilla/db"
import { initializeYoutubeManagerPersistence } from "../src/youtube-manager/infrastructure/persistence/initialize-youtube-manager-persistence.js"

/**
 * Create an isolated in-memory or temporary YouTube Manager database.
 *
 * @param {{ filename?: string, timeout?: number }} options
 * @returns {Promise<ReturnType<typeof createSqliteDatabase>>}
 */
export async function createYoutubeManagerTestDatabase({
  filename = ":memory:",
  timeout = 5_000,
} = {}) {
  const database = createSqliteDatabase({
    filename,
    timeout,
  })
  try {
    await database.connect()
    await initializeYoutubeManagerPersistence({ database })
    return database
  } catch (error) {
    try {
      await database.close()
    } catch (closeError) {
      throw new AggregateError(
        [error, closeError],
        "YouTube Manager test database initialization and cleanup both failed",
        { cause: closeError },
      )
    }
    throw error
  }
}
