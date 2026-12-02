import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { installScenarioWorkerGuards } from "./scenario-worker-guards.js"

const require = createRequire(import.meta.url)
installScenarioWorkerGuards()
const filesystem = require("node:fs")
const filesystemPromises = require("node:fs/promises")

async function isEsmImportBlocked() {
  try {
    await import("node:child_process")
    return false
  } catch {
    return true
  }
}

function getBlockedModules() {
  const blockedModules = []
  for (const moduleName of [
    "node:child_process",
    "node:worker_threads",
    "node:sqlite",
    "node:http2",
    "node:net",
    "@coinzilla/brokers",
    "@coinzilla/db",
    "@coinzilla/journal",
    "../../../../../packages/brokers/src/index.js",
  ]) {
    try {
      require(moduleName)
    } catch {
      blockedModules.push(moduleName)
    }
  }
  return blockedModules
}

async function getSensitiveReadResults() {
  const databasePath = fileURLToPath(new URL("../../../../../apps/harvester/test/scenarios/fixtures/hsr-account-state.sqlite", import.meta.url))
  const environmentPath = fileURLToPath(new URL("../../../../../apps/harvester/.env.hsr-test", import.meta.url))
  let outsideReadBlocked = false
  try {
    filesystem.readFileSync("/etc/passwd")
  } catch (error) {
    outsideReadBlocked = error.code === "SCENARIO_READ_BLOCKED"
  }
  let sensitiveDbReadBlocked = false
  try {
    filesystem.readFileSync(databasePath)
  } catch (error) {
    sensitiveDbReadBlocked = error.code === "SCENARIO_READ_BLOCKED"
  }
  let promiseSensitiveReadBlocked = false
  try {
    await filesystemPromises.readFile(environmentPath)
  } catch (error) {
    promiseSensitiveReadBlocked = error.code === "SCENARIO_READ_BLOCKED"
  }
  let readOpenBlocked = false
  try {
    filesystem.openSync(databasePath, "r")
  } catch (error) {
    readOpenBlocked = error.code === "SCENARIO_READ_BLOCKED"
  }
  let promiseReadOpenBlocked = false
  try {
    await filesystemPromises.open(databasePath, "r")
  } catch (error) {
    promiseReadOpenBlocked = error.code === "SCENARIO_READ_BLOCKED"
  }
  let callbackReadBlocked = false
  await new Promise((resolve) => {
    filesystem.readFile(environmentPath, (error) => {
      callbackReadBlocked = error?.code === "SCENARIO_READ_BLOCKED"
      resolve()
    })
  })
  let streamReadBlocked = false
  try {
    const stream = filesystem.createReadStream(databasePath)
    await new Promise((resolve) => {
      stream.once("error", (error) => {
        streamReadBlocked = error.code === "SCENARIO_READ_BLOCKED"
        resolve()
      })
      stream.once("end", resolve)
      stream.resume()
    })
  } catch (error) {
    streamReadBlocked = error.code === "SCENARIO_READ_BLOCKED"
  }
  const allowedSourceRead = filesystem.readFileSync(fileURLToPath(import.meta.url), "utf8").length > 0
  return {
    outsideReadBlocked,
    sensitiveDbReadBlocked,
    promiseSensitiveReadBlocked,
    readOpenBlocked,
    promiseReadOpenBlocked,
    callbackReadBlocked,
    streamReadBlocked,
    allowedSourceRead,
  }
}

async function isFetchBlocked() {
  try {
    await globalThis.fetch("http://127.0.0.1/")
    return false
  } catch {
    return true
  }
}

async function isHarvesterBrokerAdapterImportBlocked() {
  try {
    await import("../brokers/binance-broker-adapter.js")
    return false
  } catch {
    return true
  }
}

async function getBlockedPersistenceSourceImports() {
  const blocked = []
  for (const moduleName of [
    "../../../../../packages/db/src/index.js",
    "../../../../../packages/journal/src/index.js",
    "../operational-state/create-file-store.js",
  ]) {
    try {
      await import(moduleName)
    } catch {
      blocked.push(moduleName)
    }
  }
  return blocked
}

async function isDirectBrokerSourceImportBlocked() {
  try {
    await import("../../../../../packages/brokers/src/index.js")
    return false
  } catch {
    return true
  }
}

function isSyncWriteBlocked({ writePath }) {
  try {
    require("node:fs").writeFileSync(writePath, "blocked")
    return false
  } catch {
    return true
  }
}

async function getPromiseWriteResults({ writePath }) {
  const fsPromises = require("node:fs/promises")
  let esmPromiseWriteBlocked = false
  try {
    const { writeFile } = await import("node:fs/promises")
    await writeFile(writePath, "blocked")
  } catch {
    esmPromiseWriteBlocked = true
  }
  let promiseWriteBlocked = false
  try {
    await fsPromises.writeFile(writePath, "blocked")
  } catch {
    promiseWriteBlocked = true
  }
  let writeOpenBlocked = false
  try {
    await fsPromises.open(writePath, "w")
  } catch {
    writeOpenBlocked = true
  }
  return {
    promiseWriteBlocked,
    esmPromiseWriteBlocked,
    writeOpenBlocked,
  }
}

async function collectGuardResults({ writePath }) {
  return {
    blockedModules: getBlockedModules(),
    esmImportBlocked: await isEsmImportBlocked(),
    fetchBlocked: await isFetchBlocked(),
    syncWriteBlocked: isSyncWriteBlocked({ writePath }),
    ...await getPromiseWriteResults({ writePath }),
    directBrokerSourceImportBlocked: await isDirectBrokerSourceImportBlocked(),
    harvesterBrokerAdapterImportBlocked: await isHarvesterBrokerAdapterImportBlocked(),
    blockedPersistenceSourceImports: await getBlockedPersistenceSourceImports(),
    ...await getSensitiveReadResults(),
    secretInherited: process.env.COINZILLA_SCENARIO_TEST_SECRET !== undefined,
  }
}

process.on("message", async (message) => {
  if (message?.type !== "execute") {
    return
  }
  process.send?.({
    type: "started",
    runId: message.runId,
  })
  const output = await collectGuardResults({
    writePath: message.input.writePath,
  })
  process.send?.({
    runId: message.runId,
    ok: true,
    output,
  })
  process.disconnect?.()
})

process.send?.({ type: "ready" })
