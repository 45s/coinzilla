import { createSqliteDatabase } from "@coinzilla/db"
import { HARVESTER_RELATIONAL_MIGRATIONS } from "../src/persistence/infrastructure/relational-migrations.js"
import { initializeYoutubeManagerPersistence } from "../src/youtube-manager/infrastructure/persistence/initialize-youtube-manager-persistence.js"

/**
 * Create an in-memory or temporary Harvester database with the optional YouTube schema.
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
    await database.migrate(HARVESTER_RELATIONAL_MIGRATIONS)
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
