import { createSqliteDatabase } from "@coinzilla/db"
import { YOUTUBE_MANAGER_MIGRATIONS } from "./youtube-manager-migrations.js"

/**
 * Open the application-owned SQLite database and apply its immutable schema history.
 *
 * @param {{ filename: string, timeout?: number }} options
 * @returns {Promise<ReturnType<typeof createSqliteDatabase>>}
 */
export async function createYoutubeManagerDatabase({ filename, timeout = 5_000 }) {
  const database = createSqliteDatabase({
    filename,
    timeout,
  })
  try {
    await database.connect()
    await database.migrate(YOUTUBE_MANAGER_MIGRATIONS)
    return database
  } catch (error) {
    try {
      await database.close()
    } catch (closeError) {
      throw new AggregateError(
        [error, closeError],
        "YouTube Manager database initialization and cleanup both failed",
        {
          cause: closeError,
        },
      )
    }
    throw error
  }
}
