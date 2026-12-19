import { YOUTUBE_MANAGER_RELATIONAL_MIGRATIONS } from "./youtube-manager-migrations.js"

/**
 * Apply optional YouTube schema to Harvester's already-connected relational database.
 *
 * @param {{ database: object }} input
 * @returns {Promise<object>} The same connected database handle.
 */
export async function initializeYoutubeManagerPersistence({ database } = {}) {
  if (!database || typeof database.migrate !== "function") {
    throw new TypeError("YouTube Manager persistence requires Harvester's connected relational database.")
  }
  await database.migrate(YOUTUBE_MANAGER_RELATIONAL_MIGRATIONS, { historyTable: "youtube_manager_schema_migrations" })
  return database
}
