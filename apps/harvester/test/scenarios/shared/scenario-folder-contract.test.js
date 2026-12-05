import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"
import { recoverySellerScenarioRegistry } from "../recovery-seller/registry/index.js"

const scenarioDirectory = new URL(
  "../recovery-seller/buy-sell-buy/production-simple-cycle/",
  import.meta.url,
)
const registryPath = new URL(
  "../recovery-seller/registry/index.js",
  import.meta.url,
)
const packagePath = new URL("../../../package.json", import.meta.url)
const executionDiscoveryPath = new URL(
  "./scenario-execution-discovery.test.js",
  import.meta.url,
)

test("every business case folder keeps its canonical scenario beside its HSR execution test", async () => {
  const scenarioSource = await readFile(
    new URL("scenario.js", scenarioDirectory),
    "utf8",
  )
  const executionSource = await readFile(
    new URL("execution.test.js", scenarioDirectory),
    "utf8",
  )

  assert.match(
    scenarioSource,
    /defineScenario/,
    "A business case scenario.js must declare the canonical shared scenario definition.",
  )
  assert.match(
    executionSource,
    /from ["']\.\/scenario\.js["']/,
    "A business case execution.test.js must import its sibling canonical scenario.",
  )
  assert.match(
    executionSource,
    /executeWithHsr/,
    "A business case execution.test.js must execute the canonical scenario through HSR.",
  )
})

test("new scenario folders are discovered without manual registry or test-list edits", async () => {
  const registrySource = await readFile(registryPath, "utf8")
  const packageJson = JSON.parse(await readFile(packagePath, "utf8"))
  const executionDiscoverySource = await readFile(executionDiscoveryPath, "utf8")
  const targetedTestFiles = packageJson.config.targetedTestFiles

  assert.doesNotMatch(
    registrySource,
    /buy-sell-buy\\/production-simple-cycle\\/scenario\\.js/,
    "A new business case must not require a manual import in the strategy registry.",
  )
  assert.ok(
    recoverySellerScenarioRegistry.some(({ id }) => id === "RS-005-016"),
    "The shared registry must discover the per-case definition for DSR and HSR.",
  )
  assert.match(
    executionDiscoverySource,
    /execution\\.test\\.js/,
    "The shared test discovery entry point must discover per-case execution.test.js files.",
  )
  assert.ok(
    targetedTestFiles.includes("test/scenarios/shared/scenario-execution-discovery.test.js"),
    "The targeted suite must run the shared scenario-test discovery entry point.",
  )
  assert.ok(
    !targetedTestFiles.includes("test/scenarios/recovery-seller/buy-sell-buy/production-simple-cycle/execution.test.js"),
    "Individual scenario execution tests must not require manual targetedTestFiles registration.",
  )
})
