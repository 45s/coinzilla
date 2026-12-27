import { pathToFileURL } from "node:url"
import { defaultLogger } from "./archive-debug-session/shared.js"
import { runHarvesterDebugArchive } from "./archive-debug-session/archive-output.js"
import { PACKAGE_DIRECTORY, path, fileURLToPath, createHarvesterArchiveCliIdentity } from "./archive-debug-session/shared.js"
export { copyFileRange } from "./archive-debug-session/file-copy.js"
export { copyStableFile } from "./archive-debug-session/file-copy.js"
export { assertSourceFileStable } from "./archive-debug-session/file-copy.js"
export { verifyArchive } from "./archive-debug-session/archive-io.js"
export { publishArchive } from "./archive-debug-session/archive-io.js"
export { runHarvesterDebugArchive } from "./archive-debug-session/archive-output.js"

async function main() {
  const args = process.argv.slice(2)
  if (args.length === 1 && args[0] === "--version") {
    process.stdout.write(`${createHarvesterArchiveCliIdentity({
      application: "harvester-debug-archive",
      packageDirectory: PACKAGE_DIRECTORY,
    })}\n`)
    return
  }
  if (args.length > 0) {
    throw new TypeError("Usage: archive:debug [--version]")
  }
  process.stdout.write(`${createHarvesterArchiveCliIdentity({
      application: "harvester-debug-archive",
      packageDirectory: PACKAGE_DIRECTORY,
    })}\n`)
  const result = await runHarvesterDebugArchive({ args })
  const summary = [
    "Harvester lightweight debug archive collected and locally verified.",
    `Archive: ${result.archiveName}`,
    `Created: ${result.createdAt}`,
    `Matching trading logs available: ${result.matchingTradingLogsAvailable}`,
    result.matchingTradingLogsAvailable
      ? `Matched runtime: ${result.logRuntimeSessionId}`
      : `Unmatched recovery runtime: ${result.unmatchedRuntimeSessionId}`,
    "Included: all identified testnet/live session evidence as separate sessions, recovery-facts/ and data_commit_hash",
    "Excluded: all data/ (databases/backups), all logs/cumulative/ and unclassified log-root entries",
    `Local archive: ${result.localArchive}`,
  ].join("\n")
  process.stdout.write(`${summary}\n`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main()
  } catch (error) {
    process.stderr.write(`Harvester debug archive collection failed: ${error.message}\n`)
    process.exitCode = 1
  }
}

