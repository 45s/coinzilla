import { createServer } from "node:http"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { createScenarioRunnerHost } from "../../src/infrastructure/http/create-scenario-runner-host.js"
import { createFileScenarioWorkspaceStore } from "../../src/infrastructure/persistence/create-file-scenario-workspace-store.js"
import { handleScenarioRunnerRequest } from "../../src/infrastructure/http/scenario-runner-api.js"
import { createNodeGuardedSimulationLauncher } from "../../src/infrastructure/scenario-runner/create-node-guarded-simulation-launcher.js"
import { createProcessScenarioAdapter } from "../../src/infrastructure/scenario-runner/create-process-scenario-adapter.js"
import { getRecoverySellerRunnerCatalog } from "../scenarios/recovery-seller/runner-adapter.js"
import { recoverySellerScenarioRegistry } from "../scenarios/recovery-seller/registry/index.js"

async function createIntegrationHost() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "coinzilla-dsr-dashboard-integration-"))
  const scenarios = getRecoverySellerRunnerCatalog({
    scenarioDefinitions: recoverySellerScenarioRegistry,
  })
  const adapter = createProcessScenarioAdapter({
    strategyId: "RS",
    spawnSandboxedWorker: createNodeGuardedSimulationLauncher(),
  })
  const host = createScenarioRunnerHost({
    adapters: [adapter],
    strategyRegistrations: [{
      strategyId: "RS",
      strategyName: "Recovery Seller",
      scenarios,
    }],
    workspaceStore: createFileScenarioWorkspaceStore({
      directory,
    }),
  })
  return {
    directory,
    host,
  }
}

function createHttpServer({ host }) {
  return createServer((...args) => {
    const [request, response] = args
    const { url = "/" } = request
    const pathname = new URL(url, "http://127.0.0.1").pathname
    void handleScenarioRunnerRequest({
      request,
      response,
      pathname,
      runner: host.runner,
      catalog: host.catalog,
      workspace: host.workspace,
    })
  })
}

async function listen({ server }) {
  await new Promise((...args) => {
    const [resolve, reject] = args
    server.once("error", reject)
    server.listen(0, "127.0.0.1", resolve)
  })
  const address = server.address()
  if (!address || typeof address === "string") {
    throw new Error("The DSR integration HTTP server did not bind a TCP port.")
  }
  process.stdout.write(`DSR_TEST_SERVER_READY ${address.port}\n`)
}

async function closeServer({ server, host, directory }) {
  await new Promise((...args) => {
    const [resolve, reject] = args
    server.close((error) => error ? reject(error) : resolve())
  })
  await host.runner.close()
  await rm(directory, {
    recursive: true,
    force: true,
  })
}

const { directory, host } = await createIntegrationHost()
const server = createHttpServer({ host })
let closing = false

async function shutdown() {
  if (closing) {
    return
  }
  closing = true
  await closeServer({
    server,
    host,
    directory,
  })
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    void shutdown()
      .then(() => process.exit(0))
      .catch((error) => {
        process.stderr.write(`DSR integration server shutdown failed: ${error.message}\n`)
        process.exit(1)
      })
  })
}

await listen({ server })
