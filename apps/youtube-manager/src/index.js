import { fileURLToPath } from "node:url"
import { captureBuildMetadata } from "@coinzilla/utils"
import packageMetadata from "../package.json" with { type: "json" }
import { resolveServerConfig } from "./config/resolve-server-config.js"
import { createYoutubeManagerServer } from "./infrastructure/http/create-youtube-manager-server.js"

const APPLICATION_ROOT = fileURLToPath(new URL("../../", import.meta.url))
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

function registerShutdown({ server }) {
  let shuttingDown = false
  const shutdown = (signal) => {
    if (shuttingDown) {
      return
    }
    shuttingDown = true
    process.stdout.write(`youtube-manager shutdown signal=${signal}\n`)
    server.close((error) => {
      if (error) {
        process.stderr.write("youtube-manager shutdown failed\n")
        process.exitCode = 1
      }
    })
  }
  process.on("SIGINT", () => shutdown("SIGINT"))
  process.on("SIGTERM", () => shutdown("SIGTERM"))
}

async function startServer() {
  const config = resolveServerConfig({ env: process.env })
  const { server } = createYoutubeManagerServer()
  await new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(config.port, config.host, resolve)
  })
  const address = server.address()
  printProcessIdentity()
  process.stdout.write(`youtube-manager listening host=${config.host} port=${address.port}\n`)
  registerShutdown({ server })
}

if (process.argv.includes("--version")) {
  printProcessIdentity()
} else {
  await startServer()
}
