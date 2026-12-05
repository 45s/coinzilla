import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"

const scenarioDirectory = new URL(
  "../recovery-seller/buy-sell-buy/production-simple-cycle/",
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
