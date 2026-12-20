import { YOUTUBE_MANAGER_RELATIONAL_MIGRATIONS } from "./youtube-manager-migrations.js"

/**
 * Apply the YouTube schema to its dedicated SQLite database.
 *
 * @param {{ database: object }} input
 * @returns {Promise<object>} The same connected YouTube Manager database handle.
 */
export async function initializeYoutubeManagerPersistence({ database } = {}) {
  if (!database || database.state !== "connected" || typeof database.migrate !== "function") {
    throw new TypeError("YouTube Manager persistence requires its own connected SQLite database.")
  }
  await database.migrate(YOUTUBE_MANAGER_RELATIONAL_MIGRATIONS, {
    historyTable: "youtube_manager_schema_migrations",
  })
  return database
}
