import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { createScenarioRunnerHost } from "../../infrastructure/http/create-scenario-runner-host.js"
import { createUnavailableScenarioAdapter } from "../../infrastructure/scenario-runner/create-unavailable-scenario-adapter.js"
import { createProcessScenarioAdapter } from "../../infrastructure/scenario-runner/create-process-scenario-adapter.js"
import { createLinuxBubblewrapSandboxLauncher } from "../../infrastructure/scenario-runner/create-linux-bubblewrap-sandbox-launcher.js"
import { createNodeGuardedSimulationLauncher } from "../../infrastructure/scenario-runner/create-node-guarded-simulation-launcher.js"
import { SCENARIO_WORKER_ADAPTERS } from "../../../test/scenarios/shared/worker-adapters.js"
import { getScenarioRunnerStrategyRegistrations } from "../../../test/scenarios/shared/scenario-runner-strategy-registrations.js"

const HARVESTER_REPOSITORY_ROOT = fileURLToPath(new URL("../../../../..", import.meta.url))
const GIT_COMMIT_SHA_PATTERN = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i

function resolveScenarioRunnerSourceRevision({ env } = {}) {
  const configuredRevision = env.COINZILLA_SOURCE_REVISION
  if (configuredRevision !== undefined) {
    return typeof configuredRevision === "string" && GIT_COMMIT_SHA_PATTERN.test(configuredRevision)
      ? configuredRevision.toLowerCase()
      : null
  }
  try {
    const sourceRevision = execFileSync("git", [
      "-C", HARVESTER_REPOSITORY_ROOT, "rev-parse", "--verify", "HEAD",
    ], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim()
    if (!GIT_COMMIT_SHA_PATTERN.test(sourceRevision)) {
      return null
    }
    const worktreeStatus = execFileSync("git", [
      "-C", HARVESTER_REPOSITORY_ROOT, "status", "--porcelain", "--untracked-files=all",
    ], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim()
    return worktreeStatus ? null : sourceRevision.toLowerCase()
  } catch {
    return null
  }
}

function createScenarioRunnerAdapters({ env, platform } = {}) {
  let launcher
  let unavailableReason

  if (platform === "linux") {
    if (env.HARVESTER_SCENARIO_SANDBOX !== "linux-bubblewrap") {
      unavailableReason = "The verified Linux OS sandbox is not configured; set HARVESTER_SCENARIO_SANDBOX=linux-bubblewrap."
    } else {
      try {
        launcher = createLinuxBubblewrapSandboxLauncher()
      } catch {
        unavailableReason = "The configured Linux Bubblewrap/prlimit sandbox failed verification."
      }
    }
  } else if (platform === "win32" && env.NODE_ENV !== "production") {
    try {
      launcher = createNodeGuardedSimulationLauncher()
    } catch {
      unavailableReason = "The Windows development guarded-simulation worker could not be initialized."
    }
  } else if (platform === "win32") {
    unavailableReason = "Windows production requires a verified OS sandbox; the Node guarded-simulation launcher is development-only."
  } else {
    unavailableReason = "No verified OS sandbox is available on this host platform."
  }

  return SCENARIO_WORKER_ADAPTERS.map(({ strategyId }) => {
    if (!launcher) {
      return createUnavailableScenarioAdapter({
        strategyId,
        reason: `${unavailableReason} ${strategyId} scenario execution remains blocked.`,
      })
    }
    try {
      return createProcessScenarioAdapter({
        strategyId,
        spawnSandboxedWorker: launcher,
      })
    } catch {
      return createUnavailableScenarioAdapter({
        strategyId,
        reason: `${strategyId} scenario execution could not initialize its isolated worker adapter.`,
      })
    }
  })
}

export function createTradingHistoryScenarioRunnerHost({ eventBus, env, platform } = {}) {
  return createScenarioRunnerHost({
    eventBus,
    adapters: createScenarioRunnerAdapters({
      env,
      platform,
    }),
    strategyRegistrations: getScenarioRunnerStrategyRegistrations(),
    sourceRevision: resolveScenarioRunnerSourceRevision({ env }),
  })
}
