import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import * as fsPromises from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { createFileOperationalStateStore } from "../../operational-state/infrastructure/create-file-store.js"
import { StrategyId } from "../../shared/domain/strategy-ids.js"
import { DEFAULT_OPERATIONAL_STATE_DIRECTORY } from "../../operational-state/infrastructure/resolve-directory.js"
import { prepareProcessOperationalStateStore } from "./prepare-process-store.js"
import { applyHarvesterComponentEnvironmentOverrides } from "../../infrastructure/config/apply-component-environment-overrides.js"

const config = ({
  recovery = false,
  operator = false,
  lpr = false,
  lprPairEnabled = lpr,
} = {}) => ({
  strategies: {
    [StrategyId.COIN_GRABBER]: { settings: { processRecovery: { enabled: recovery } } },
    [StrategyId.LEGACY_POSITION_REDUCER]: {
      enabled: lpr,
      pairs: {
        LINEAUSDT: { enabled: lprPairEnabled },
      },
    },
  },
  operatorControl: { telegram: { enabled: operator } },
})
async function createUncheckpointedOperationalStateStoreFixture({ directory } = {}) {
  const manifestPath = path.join(directory, "manifest.jsonl")
  let failManifestAppend = false
  const fileSystem = {
    ...fsPromises,
    open: async (...parameters) => {
      const [target, ...args] = parameters
      if (failManifestAppend && target === manifestPath && args[0] === "a") {
        return {
          writeFile: async () => {
            throw new Error("simulated manifest checkpoint append failure")
          },
          sync: async () => {},
          close: async () => {},
        }
      }
      return fsPromises.open(target, ...args)
    },
  }
  const interruptedStore = createFileOperationalStateStore({
    directory,
    runtimeSessionId: "startup-boundary-session",
    fileSystem,
  })
  const initialized = await interruptedStore.initialize()
  failManifestAppend = true
  const interruptedAppend = await interruptedStore.append({
    factId: "operator-control:startup-boundary",
    factType: "OPERATOR_MARKET_PAUSED",
    data: {
      requestId: "startup-boundary",
      actorId: "test-operator",
      symbol: "BTCUSDT",
    },
  })
  return {
    initialized,
    interruptedAppend,
    factsPath: path.join(directory, "facts.jsonl"),
    manifestPath,
  }
}

const store = () => ({
  initializeIfEmpty: async () => ({
    ok: true,
    data: {
      ready: true,
      initialized: false,
    },
  }),
  verify: async () => ({
    ok: true,
    data: {
      valid: true,
      durableWriteSupported: true,
    },
  }),
})

test("skips store creation when neither strategy requires durable operational state", async () => {


  let calls = 0
  assert.equal(await prepareProcessOperationalStateStore({
    appConfig: config({ operator: true }),
    runtimeSessionId: "session",
    createOperationalStateStore: () => { calls += 1 },
  }), undefined)
  assert.equal(calls, 0, "Telegram-only operator control must not create the Operational State Store")
})

test("prepares the verified store for enabled LPR markets without enabling CG restart recovery", async () => {
  let options
  const expected = store()
  const actual = await prepareProcessOperationalStateStore({
    appConfig: config({ lpr: true }),
    env: {},
    runtimeSessionId: "session",
    createOperationalStateStore: (value) => { options = value; return expected },
  })
  assert.strictEqual(actual, expected, "enabled LPR must receive its verified durable STOP store")
  assert.equal(options.directory, DEFAULT_OPERATIONAL_STATE_DIRECTORY, "LPR must use the canonical package-local ledger")
  assert.equal(options.runtimeSessionId, "session", "the store must be bound to the current process session")
})

test("constructs only one store when both CG restart recovery and LPR are enabled", async () => {
  let calls = 0
  const expected = store()
  const actual = await prepareProcessOperationalStateStore({
    appConfig: config({
      recovery: true,
      lpr: true,
    }),
    runtimeSessionId: "session",
    createOperationalStateStore: () => {
      calls += 1
      return expected
    },
  })
  assert.strictEqual(actual, expected, "both strategies must share the process-owned Operational State Store")
  assert.equal(calls, 1, "the process must construct the shared store exactly once")
})

test("keeps Operational State Store selection independent of local history and Ledger components", async () => {
  const expected = store()
  let calls = 0
  const actual = await prepareProcessOperationalStateStore({
    appConfig: {
      ...config({ recovery: true }),
      components: {
        recoveryOperationStore: { enabled: true },
        localTradingHistory: { enabled: false },
        ledger: { enabled: true },
      },
    },
    runtimeSessionId: "recovery-store-independent-components",
    createOperationalStateStore: () => { calls += 1; return expected },
  })
  assert.strictEqual(actual, expected, "The recovery Operation Store must remain available when local trading history is disabled.")
  assert.equal(calls, 1, "Independent history and Ledger selections must not suppress store construction.")
})

test("does not prepare the store for globally disabled LPR or LPR without enabled markets", async () => {
  let calls = 0
  const createOperationalStateStore = () => { calls += 1; return store() }
  assert.equal(await prepareProcessOperationalStateStore({
    appConfig: config({ lpr: false }),
    runtimeSessionId: "session",
    createOperationalStateStore,
  }), undefined, "globally disabled LPR must not require the store")
  assert.equal(await prepareProcessOperationalStateStore({
    appConfig: config({
        lpr: true,
        lprPairEnabled: false,
      }),
    runtimeSessionId: "session",
    createOperationalStateStore,
  }), undefined, "LPR without enabled markets must not require the store")
  assert.equal(calls, 0, "inactive LPR configuration must not construct the store")
})

test("prepares the LPR safety store when process-restart recovery is disabled", async () => {
  let calls = 0
  const expected = store()
  const actual = await prepareProcessOperationalStateStore({
    appConfig: {
      ...config({ lpr: true }),
      components: { recoveryOperationStore: { enabled: false } },
    },
    env: {},
    runtimeSessionId: "process-recovery-disabled-lpr-enabled",
    createOperationalStateStore: () => {
      calls += 1
      return expected
    },
  })

  assert.strictEqual(actual, expected,
    "Enabled LPR must retain its durable STOP store independently of process-restart recovery.")
  assert.equal(calls, 1, "The LPR-owned durable safety requirement must construct the store exactly once.")
})

test("the recovery Operation Store component gates only the CG process-restart store dependency", async () => {
  let calls = 0
  const result = await prepareProcessOperationalStateStore({
    appConfig: {
      ...config({ recovery: true }),
      components: { recoveryOperationStore: { enabled: false } },
    },
    runtimeSessionId: "process-recovery-store-disabled",
    createOperationalStateStore: () => {
      calls += 1
      return store()
    },
  })

  assert.equal(result, undefined, "Disabling the ADR-0001 component must prevent it from being prepared for CG process-restart recovery.")
  assert.equal(calls, 0, "The store component switch must gate only this store dependency.")
})

test("does not create the Operational State Store when its component is OFF for CG restart recovery and LPR is disabled", async () => {
  let calls = 0
  const actual = await prepareProcessOperationalStateStore({
    appConfig: {
      ...config({ lpr: false }),
      components: { recoveryOperationStore: { enabled: false } },
    },
    runtimeSessionId: "no-recovery-dependencies",
    createOperationalStateStore: () => { calls += 1; return store() },
  })

  assert.equal(actual, undefined)
  assert.equal(calls, 0, "No Operational State Store is needed when process restoration and every strategy-owned durable requirement are disabled.")
})

test("uses the documented default directory when restart recovery is enabled", async () => {
  let options
  const expected = store()
  const actual = await prepareProcessOperationalStateStore({
    appConfig: config({ recovery: true }),
    env: {},
    runtimeSessionId: "session",
    createOperationalStateStore: (value) => { options = value; return expected },
  })
  assert.strictEqual(actual, expected)
  assert.equal(options.directory, DEFAULT_OPERATIONAL_STATE_DIRECTORY)
  assert.equal(path.basename(options.directory), "recovery-facts")
  assert.ok(options.directory.endsWith(path.join("apps", "harvester", "recovery-facts")))
  assert.equal(options.runtimeSessionId, "session")
})

test("honors a valid absolute OPERATIONAL_STATE_DIRECTORY", async () => {
  let options
  await prepareProcessOperationalStateStore({
    appConfig: config({ recovery: true }),
    env: { OPERATIONAL_STATE_DIRECTORY: path.resolve("ledger") },
    runtimeSessionId: "session",
    createOperationalStateStore: (value) => { options = value; return store() },
  })
  assert.equal(options.directory, path.resolve("ledger"))
})

test("rejects malformed OPERATIONAL_STATE_DIRECTORY before calling the factory", async () => {
  let calls = 0
  await assert.rejects(
    prepareProcessOperationalStateStore({
      appConfig: config({ recovery: true }),
      env: { OPERATIONAL_STATE_DIRECTORY: "relative/path" },
      runtimeSessionId: "session",
      createOperationalStateStore: () => { calls += 1 },
    }),
    (error) => error.code === "PROCESS_OPERATIONAL_STATE_DIRECTORY_INVALID" &&
      error.message.includes("OPERATIONAL_STATE_DIRECTORY"),
  )
  assert.equal(calls, 0)
})

test("wraps store factory failures with stage, path and original cause", async () => {
  const cause = new Error("disk unavailable")
  await assert.rejects(
    prepareProcessOperationalStateStore({
      appConfig: config({ recovery: true }),
      env: {},
      runtimeSessionId: "session",
      createOperationalStateStore: () => { throw cause },
    }),
    (error) => error.code === "PROCESS_OPERATIONAL_STATE_STORE_CREATE_FAILED" &&
      error.cause === cause &&
      error.message.includes("recovery-facts"),
  )
})

test("rejects invalid stores and stores without verification support", async () => {
  await assert.rejects(
    prepareProcessOperationalStateStore({
      appConfig: config({ recovery: true }),
      runtimeSessionId: "session",
      createOperationalStateStore: () => null,
    }),
    (error) => error.code === "PROCESS_OPERATIONAL_STATE_STORE_INVALID",
  )
  await assert.rejects(
    prepareProcessOperationalStateStore({
      appConfig: config({ recovery: true }),
      runtimeSessionId: "session",
      createOperationalStateStore: () => ({
        initializeIfEmpty: async () => ({
          ok: true,
          data: {
            ready: true,
            initialized: false,
          },
        }),
      }),
    }),
    (error) => error.code === "PROCESS_OPERATIONAL_STATE_VERIFY_UNAVAILABLE",
  )
})

test("fails closed when recovery ledger verification fails or throws", async () => {
  const invalid = new Error("corrupt chain")
  await assert.rejects(
    prepareProcessOperationalStateStore({
      appConfig: config({ recovery: true }),
      runtimeSessionId: "session",
      createOperationalStateStore: () => ({
        initializeIfEmpty: async () => ({
          ok: true,
          data: {
            ready: true,
            initialized: false,
          },
        }),
        verify: async () => ({
          ok: false,
          errors: [invalid],
        }),
      }),
    }),
    (error) => error.code === "PROCESS_OPERATIONAL_STATE_VERIFICATION_FAILED" && error.cause === invalid,
  )
  const thrown = new Error("read EIO")
  await assert.rejects(
    prepareProcessOperationalStateStore({
      appConfig: config({ recovery: true }),
      runtimeSessionId: "session",
      createOperationalStateStore: () => ({
        initializeIfEmpty: async () => ({
          ok: true,
          data: {
            ready: true,
            initialized: false,
          },
        }),
        verify: async () => { throw thrown },
      }),
    }),
    (error) => error.code === "PROCESS_OPERATIONAL_STATE_VERIFICATION_FAILED" && error.cause === thrown,
  )
})

test("reports invalid session identity and factory dependencies", async () => {
  await assert.rejects(
    prepareProcessOperationalStateStore({
      appConfig: config({ recovery: true }),
      runtimeSessionId: "",
    }),
    (error) => error.code === "PROCESS_OPERATIONAL_STATE_SESSION_ID_INVALID",
  )
  await assert.rejects(
    prepareProcessOperationalStateStore({
      appConfig: config({ recovery: true }),
      runtimeSessionId: "session",
      createOperationalStateStore: null,
    }),
    (error) => error.code === "PROCESS_OPERATIONAL_STATE_FACTORY_INVALID",
  )
})

test("ignores the removed DURABLE_FACTS_DIRECTORY override", async () => {
  let options
  await prepareProcessOperationalStateStore({
    appConfig: config({ recovery: true }),
    env: { DURABLE_FACTS_DIRECTORY: path.resolve("legacy-recovery-facts") },
    runtimeSessionId: "session",
    createOperationalStateStore: (value) => { options = value; return store() },
  })
  assert.equal(options.directory, DEFAULT_OPERATIONAL_STATE_DIRECTORY)
})

test("uses the canonical override and ignores the removed legacy variable", async () => {
  let options
  const canonicalDirectory = path.resolve("new-store")
  await prepareProcessOperationalStateStore({
    appConfig: config({ recovery: true }),
    env: {
      OPERATIONAL_STATE_DIRECTORY: canonicalDirectory,
      DURABLE_FACTS_DIRECTORY: path.resolve("old-store"),
    },
    runtimeSessionId: "session",
    createOperationalStateStore: (value) => { options = value; return store() },
  })
  assert.equal(options.directory, canonicalDirectory)
})

test("initializes an empty store before verifying the process-owned ledger", async () => {
  const operations = []
  const expectedStore = {
    initializeIfEmpty: async () => {
      operations.push("initializeIfEmpty")
      return {
        ok: true,
        data: {
          ready: true,
          initialized: true,
        },
      }
    },
    verify: async () => {
      operations.push("verify")
      return {
        ok: true,
        data: {
          valid: true,
          durableWriteSupported: true,
        },
      }
    },
  }
  await prepareProcessOperationalStateStore({
    appConfig: config({ lpr: true }),
    runtimeSessionId: "session",
    createOperationalStateStore: () => expectedStore,
  })
  assert.deepEqual(operations, ["initializeIfEmpty", "verify"], "Startup must initialize only an empty ledger, then verify it before returning the store.")
})

test("creates the complete ledger automatically when the required directory is missing", async (t) => {
  const parentDirectory = await mkdtemp(path.join(os.tmpdir(), "harvester-operational-state-first-start-"))
  t.after(() => rm(parentDirectory, {
    recursive: true,
    force: true,
  }))
  const directory = path.join(parentDirectory, "nested", "recovery-facts")

  const operationalStateStore = await prepareProcessOperationalStateStore({
    appConfig: config({ lpr: true }),
    env: { OPERATIONAL_STATE_DIRECTORY: directory },
    runtimeSessionId: "first-start-missing-directory",
    createOperationalStateStore: (options) => createFileOperationalStateStore(options),
  })

  assert.deepEqual(
    (await readdir(directory)).sort(),
    ["facts.jsonl", "manifest.jsonl"],
    "First startup must create exactly both required ledger streams in the missing directory.",
  )
  const read = await operationalStateStore.readAll()
  assert.equal(read.ok, true, "The newly initialized ledger must pass the production reader.")
  assert.equal(read.data.records.length, 1, "A new installation must contain only its genesis fact.")
  assert.equal(read.data.records[0].factType, "LEDGER_INITIALIZED", "The first record must identify ledger genesis.")
  assert.equal(read.data.records[0].sequence, "0", "Genesis must start at global sequence zero.")
  const verification = await operationalStateStore.verify()
  assert.equal(verification.ok, true, "Startup must return only after full ledger verification succeeds.")
  assert.equal(verification.data.durableWriteSupported, true, "The created ledger must pass the durable-write verification gate.")
})

test("creates the complete ledger automatically when the required directory exists but is empty", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "harvester-operational-state-empty-first-start-"))
  t.after(() => rm(directory, {
    recursive: true,
    force: true,
  }))

  const operationalStateStore = await prepareProcessOperationalStateStore({
    appConfig: config({ lpr: true }),
    env: { OPERATIONAL_STATE_DIRECTORY: directory },
    runtimeSessionId: "first-start-empty-directory",
    createOperationalStateStore: (options) => createFileOperationalStateStore(options),
  })

  assert.deepEqual(
    (await readdir(directory)).sort(),
    ["facts.jsonl", "manifest.jsonl"],
    "First startup must populate an empty directory with exactly both required ledger streams.",
  )
  const read = await operationalStateStore.readAll()
  assert.equal(read.ok, true, "The newly initialized empty directory must pass the production reader.")
  assert.equal(read.data.records[0].factType, "LEDGER_INITIALIZED", "The empty directory must receive a genesis fact.")
  assert.equal(read.data.records[0].sequence, "0", "Genesis must start at global sequence zero.")
})

test("does not recreate a missing stream in an existing partial ledger", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "harvester-operational-state-partial-first-start-"))
  t.after(() => rm(directory, {
    recursive: true,
    force: true,
  }))
  const manifestPath = path.join(directory, "manifest.jsonl")
  const originalManifest = `${JSON.stringify({ preserve: "existing partial evidence" })}\n`
  await writeFile(manifestPath, originalManifest, "utf8")

  await assert.rejects(
    prepareProcessOperationalStateStore({
      appConfig: config({ lpr: true }),
      env: { OPERATIONAL_STATE_DIRECTORY: directory },
      runtimeSessionId: "first-start-partial-directory",
      createOperationalStateStore: (options) => createFileOperationalStateStore(options),
    }),
    (error) => error.code === "PROCESS_OPERATIONAL_STATE_INITIALIZATION_FAILED" &&
      error.cause?.code === "DURABLE_FACTS_LEDGER_INCOMPLETE" &&
      error.message.includes("both facts.jsonl and manifest.jsonl"),
    "An existing partial ledger must fail closed with an actionable startup error.",
  )

  assert.deepEqual(
    (await readdir(directory)).sort(),
    ["manifest.jsonl"],
    "Startup must not synthesize the missing facts stream in an existing partial directory.",
  )
  assert.equal(
    await readFile(manifestPath, "utf8"),
    originalManifest,
    "Startup must preserve the existing manifest byte-for-byte.",
  )
})

test("fails closed in real process startup when a synced fact has no manifest checkpoint", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "harvester-process-operational-state-startup-"))
  t.after(() => rm(directory, {
    recursive: true,
    force: true,
  }))
  const fixture = await createUncheckpointedOperationalStateStoreFixture({ directory })
  assert.equal(fixture.initialized.ok, true, "The isolated real store must initialize before fault injection.")
  assert.equal(fixture.interruptedAppend.ok, false, "The interrupted append must not be acknowledged.")
  assert.equal(
    fixture.interruptedAppend.errors[0].code,
    "DURABLE_FACTS_COMMIT_UNCERTAIN",
    "The real store must classify the incomplete two-stream commit as uncertain.",
  )

  const factsBeforeStartup = await readFile(fixture.factsPath, "utf8")
  const manifestBeforeStartup = await readFile(fixture.manifestPath, "utf8")
  await assert.rejects(
    prepareProcessOperationalStateStore({
      appConfig: config({ recovery: true }),
      env: { OPERATIONAL_STATE_DIRECTORY: directory },
      runtimeSessionId: "startup-after-interruption",
      createOperationalStateStore: (options) => createFileOperationalStateStore(options),
    }),
    (error) => error.code === "PROCESS_OPERATIONAL_STATE_VERIFICATION_FAILED" &&
      error.cause?.code === "DURABLE_FACTS_INTEGRITY_FAILED" &&
      /Operational State record exists beyond the committed-head manifest journal/.test(error.cause?.message ?? ""),
    "Real process startup must reject the uncheckpointed fact before broker-capable startup.",
  )
  assert.equal(
    await readFile(fixture.factsPath, "utf8"),
    factsBeforeStartup,
    "Startup verification must not truncate, repair, or otherwise mutate the fact stream.",
  )
  assert.equal(
    await readFile(fixture.manifestPath, "utf8"),
    manifestBeforeStartup,
    "Startup verification must not synthesize or otherwise mutate a missing manifest checkpoint.",
  )
})

test("fails closed without verification when an existing partial ledger cannot be initialized safely", async () => {
  const cause = new Error("one ledger stream is missing")
  let verificationCalls = 0
  await assert.rejects(
    prepareProcessOperationalStateStore({
      appConfig: config({ lpr: true }),
      runtimeSessionId: "session",
      createOperationalStateStore: () => ({
        initializeIfEmpty: async () => ({
          ok: false,
          errors: [cause],
        }),
        verify: async () => {
          verificationCalls += 1
          return {
            ok: true,
            data: {
              valid: true,
              durableWriteSupported: true,
            },
          }
        },
      }),
    }),
    (error) => error.code === "PROCESS_OPERATIONAL_STATE_INITIALIZATION_FAILED" && error.cause === cause,
  )
  assert.equal(verificationCalls, 0, "A partial ledger must fail before ordinary verification or runtime startup.")
})

test("skips operational-state access when process recovery and LPR are disabled", async () => {
  let calls = 0
  const appConfig = config({ lpr: false })
  appConfig.components = { recoveryOperationStore: { enabled: false } }

  const result = await prepareProcessOperationalStateStore({
    appConfig,
    runtimeSessionId: "session",
    createOperationalStateStore: () => {
      calls += 1
      throw new Error("Recovery storage must not be constructed while the recovery Operation Store component is off.")
    },
  })

  assert.equal(result, undefined, "Neither process recovery nor RS requires an Operational State Store.")
  assert.equal(calls, 0, "No recovery store may be created when both independent features are disabled.")
})

test("retains LPR durable state verification when the environment disables its runtime", async () => {
  const env = { HARVESTER_LPR_ENABLED: "false" }
  const appConfig = applyHarvesterComponentEnvironmentOverrides({
    config: config({ lpr: true }),
    env,
  })
  const expected = store()
  let calls = 0
  const actual = await prepareProcessOperationalStateStore({
    appConfig,
    env,
    runtimeSessionId: "environment-disabled-lpr-safety-store",
    createOperationalStateStore: () => {
      calls += 1
      return expected
    },
  })

  assert.strictEqual(actual, expected,
    "Disabling LPR evaluations must not bypass verification of its configured durable STOP/process-boundary facts.")
  assert.equal(calls, 1, "The LPR safety store must still be constructed exactly once.")
})
