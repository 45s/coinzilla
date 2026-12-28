import { isDirectExecution } from "../../../scripts/cli-identity.js"
import os from "node:os"
import path from "node:path"
import { defaultLogger } from "@coinzilla/utils"
import { createFileOperationalStateStore } from "../src/operational-state/infrastructure/create-file-store.js"
import { resolveOperationalStateDirectory } from "../src/operational-state/infrastructure/resolve-directory.js"
import { acquireHarvesterProcessLocks } from "../src/infrastructure/process-lock/acquire-harvester-process-locks.js"
import { initializeHarvesterOperationalStateStore } from "../src/operational-state/use-cases/initialize-operational-state-store.js"
import { runInitializeOperationalState } from "../src/operational-state/use-cases/initialize-operational-state-cli.js"

const initialize = (options) => initializeHarvesterOperationalStateStore({
  ...options,
  processLockDirectory: path.join(os.homedir(), ".coinzilla", "harvester", "process-locks"),
  acquireProcessLock: acquireHarvesterProcessLocks,
  createStore: createFileOperationalStateStore,
})

if (isDirectExecution({ moduleUrl: import.meta.url })) {
  process.exitCode = await runInitializeOperationalState({
    resolveDirectory: resolveOperationalStateDirectory,
    initialize,
    logger: defaultLogger,
  })
}
