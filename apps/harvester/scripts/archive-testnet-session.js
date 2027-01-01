import { runHarvesterArchivePush } from "./archive-testnet-session/workflow.js"
import { path, fileURLToPath, createHarvesterArchiveCliIdentity, PACKAGE_DIRECTORY } from "./archive-testnet-session/shared.js"
export { runHarvesterArchivePush } from "./archive-testnet-session/workflow.js"

async function main() {
  const args = process.argv.slice(2)
  if (args.length === 1 && args[0] === "--version") {
    process.stdout.write(`${createHarvesterArchiveCliIdentity({
      application: "harvester-archive-push",
      packageDirectory: PACKAGE_DIRECTORY,
    })}\n`)
    return
  }
  if (args.length > 0) {
    throw new TypeError("Usage: archive:push [--version]")
  }
  process.stdout.write(`${createHarvesterArchiveCliIdentity({
      application: "harvester-archive-push",
      packageDirectory: PACKAGE_DIRECTORY,
    })}\n`)
  const result = await runHarvesterArchivePush({ args })
  const summary = [
    "Harvester local logs/data archive published and remotely verified.",
    `Archive: archives/${result.archiveName}`,
    `Created: ${result.createdAt}`,
    "Included: selected TESTNET session logs, TESTNET-safe cumulative records, non-production data/, recovery-facts/ and data_commit_hash",
    "Excluded: data/production/, logs/cumulative/terminal.log and unclassified log-root entries",
    `Remote commit: ${result.remoteCommit}`,
    `Local copy: ${result.localArchive}`,
    `Files verified: ${result.fileCount}`,
  ].join("\n")
  process.stdout.write(`${summary}\n`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main()
  } catch (error) {
    process.stderr.write(`Harvester archive publication failed: ${error.message}\n`)
    process.exitCode = 1
  }
}

