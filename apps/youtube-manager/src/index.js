import { once } from "node:events"
import { fileURLToPath } from "node:url"
import { captureBuildMetadata } from "@coinzilla/utils"
import packageMetadata from "../package.json" with { type: "json" }
import { resolveServerConfig } from "./config/resolve-server-config.js"
import { createYoutubeManagerDatabase } from "./infrastructure/persistence/create-youtube-manager-database.js"
import { createYoutubeManagerServer } from "./infrastructure/http/create-youtube-manager-server.js"

const APPLICATION_ROOT = fileURLToPath(new URL("../", import.meta.url))
const BUILD_METADATA = captureBuildMetadata({
  application: "youtube-manager",
  version: packageMetadata.version,
  cwd: APPLICATION_ROOT,
  env: process.env,
})
const SOURCE = BUILD_METADATA.source

function formatProcessIdentity() {
  return [
    "youtube-manager",
    `version=${BUILD_METADATA.version}`,
    `commit=${SOURCE.commit ?? "unknown"}`,
    `worktree=${SOURCE.workingTree}`,
    `node=${process.version}`,
  ].join(" ")
}

function printProcessIdentity() {
  process.stdout.write(`${formatProcessIdentity()}\n`)
}

function registerShutdown({
    server,
    database,
  }) {
  let shuttingDown = false
  const shutdown = (signal) => {
    if (shuttingDown) {
      return
    }
    shuttingDown = true
    process.stdout.write(`youtube-manager shutdown signal=${signal}\n`)
    server.close(async (error) => {
      if (error) {
        process.stderr.write("youtube-manager HTTP shutdown failed\n")
        process.exitCode = 1
      }
      try {
        await database.close()
      } catch {
        process.stderr.write("youtube-manager database shutdown failed\n")
        process.exitCode = 1
      }
    })
  }
  process.on("SIGINT", () => shutdown("SIGINT"))
  process.on("SIGTERM", () => shutdown("SIGTERM"))
}

async function startServer() {
  printProcessIdentity()
  const config = resolveServerConfig({ env: process.env })
  const database = await createYoutubeManagerDatabase({
    filename: config.databaseFilename,
    timeout: config.databaseTimeout,
  })
  const { server } = createYoutubeManagerServer({
    isReady: () => database.state === "connected",
  })
  try {
    server.listen(config.port, config.host)
    await once(server, "listening")
  } catch (error) {
    await database.close()
    throw error
  }
  const address = server.address()
  process.stdout.write(`youtube-manager listening host=${config.host} port=${address.port}\n`)
  registerShutdown({
    server,
    database,
  })
}

if (process.argv.includes("--version")) {
  printProcessIdentity()
} else {
  await startServer()
}
