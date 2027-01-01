import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { loadAppConfig } from "../../../src/infrastructure/config/load-app-config.js"
import { createHarvesterStrategyConfigValidators } from "../../../src/bootstrap/create-harvester-strategy-config-validators.js"

const strategyConfigValidators = createHarvesterStrategyConfigValidators()
const loadConfig = (options = {}) => {
  if (options === null) {
    return loadAppConfig(options)
  }
  if (typeof options === "string" || options instanceof URL) {
    return loadAppConfig({
      source: options,
      strategyConfigValidators,
    })
  }
  return loadAppConfig({
    ...options,
    strategyConfigValidators,
  })
}

function createValidConfig() {
  return {
    notifications: {
      telegram: {
        enabled: true,
        profile: "trader",
        markets: [],
        events: {},
      },
    },
    strategies: {
      CG_coinGrabber: {
        enabled: true,
        settings: {
          conservative: { enabled: true },
          aggressive: { enabled: false },
        },
        pairs: {
          LINKFDUSD: {
            enabled: true,
            tradingEnvironment: "both",
            enableVolatilityProtection: true,
            investmentLimit: "200",
            orderQuantity: "2",
            keepQuantity: 0.01,
            minProfit: 0.01,
            priceStepPercent: 0.3,
            fees: {
            makerRate: "0",
            takerRate: "0.075",
            },
          },
        },
      },
    },
  }
}

function createConfigModule(config) {
  return `export const appConfig = ${JSON.stringify(config, null, 2)};\n`
}

function createTokenSpecifications() {
  return {
    LINK: {
      baseAsset: "LINK",
      markets: {
        LINKFDUSD: {
          quoteAsset: "FDUSD",
          pricePrecision: 3,
          quantityPrecision: 2,
        },
      },
    },
  }
}

function assertAppConfigStructure(config) {
  assert.ok(config && typeof config === "object" && !Array.isArray(config), "The named appConfig export must be an object.")
  assert.ok(config.strategies && typeof config.strategies === "object", "The app config must contain strategy-owned settings.")
  assert.ok(config.strategies.CG_coinGrabber, "The app config must contain the CG_coinGrabber strategy.")
  assert.equal(Object.hasOwn(config, "runtime"), false, "Exchange-mode profiles must not be stored in the app config module.")

  const strategy = config.strategies.CG_coinGrabber
  assert.equal(typeof strategy.enabled, "boolean", "The strategy must expose its enabled state.")
  assert.ok(strategy.settings && typeof strategy.settings === "object", "The strategy must contain its settings.")
  assert.ok(strategy.pairs && typeof strategy.pairs === "object" && !Array.isArray(strategy.pairs), "The strategy must contain a pair map.")
  assert.ok(Object.keys(strategy.pairs).length > 0, "The strategy must contain at least one pair.")

  for (const pair of Object.values(strategy.pairs)) {
    assert.ok(pair && typeof pair === "object" && !Array.isArray(pair), "Each market pair must be an object.")
    assert.equal(typeof pair.enabled, "boolean", "Each pair must expose its enabled state.")
    assert.ok(["testnet", "live", "both"].includes(pair.tradingEnvironment), "Each pair must declare its explicit trading environment.")
    for (const key of [
      "investmentLimit",
      "orderQuantity",
      "keepQuantity",
      "priceStepPercent",
      "pricePrecision",
      "quantityPrecision",
    ]) {
      assert.ok(Object.hasOwn(pair, key), `The effective runtime pair must contain ${key}.`)
    }
    assert.ok(pair.fees && typeof pair.fees === "object", "Each pair must expose shared fee rates.")
    assert.equal(typeof pair.fees.makerRate, "string", "Maker fee must be an exact decimal rate.")
    assert.equal(typeof pair.fees.takerRate, "string", "Taker fee must be an exact decimal rate.")
  }
}

async function writeTokenSpecifications({ directory, specifications = createTokenSpecifications() }) {
  const path = join(directory, "token-specification.json")
  await writeFile(path, `${JSON.stringify(specifications, null, 2)}\n`, "utf8")
  return path
}

test("loads default strategy markets with registry-derived precision", async () => {
  const config = await loadConfig()
  assertAppConfigStructure(config)

  for (const [strategyId, strategy] of Object.entries(config.strategies)) {
    for (const [symbol, pair] of Object.entries(strategy.pairs ?? {})) {
      if (pair.enabled === true || Object.hasOwn(pair, "pricePrecision") || Object.hasOwn(pair, "quantityPrecision")) {
        assert.equal(Number.isInteger(pair.pricePrecision), true, `${strategyId}/${symbol} price precision must come from the token registry.`)
        assert.equal(Number.isInteger(pair.quantityPrecision), true, `${strategyId}/${symbol} quantity precision must come from the token registry.`)
      }
    }
  }
})

test("loads a named appConfig module and applies a supplied token registry", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "app-config-"))
  t.after(() => rm(directory, { recursive: true,
force: true }))
  const configPath = join(directory, "config.mjs")
  await writeFile(configPath, createConfigModule(createValidConfig()), "utf8")
  const tokenSpecificationsPath = await writeTokenSpecifications({ directory })

  const config = await loadConfig({ source: configPath,
tokenSpecificationsPath })
  assertAppConfigStructure(config)
})

test("loads a named appConfig module from a file URL", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "app-config-"))
  t.after(() => rm(directory, { recursive: true,
force: true }))
  const configPath = join(directory, "config.mjs")
  await writeFile(configPath, createConfigModule(createValidConfig()), "utf8")
  const tokenSpecificationsPath = await writeTokenSpecifications({ directory })

  const config = await loadConfig({ source: pathToFileURL(configPath),
tokenSpecificationsPath })
  assertAppConfigStructure(config)
})

test("fails closed when a configured market has no token specification", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "app-config-"))
  t.after(() => rm(directory, { recursive: true,
force: true }))
  const configPath = join(directory, "config.mjs")
  await writeFile(configPath, createConfigModule(createValidConfig()), "utf8")
  const tokenSpecificationsPath = await writeTokenSpecifications({ directory,
specifications: {} })

  await assert.rejects(
    loadConfig({ source: configPath,
tokenSpecificationsPath }),
    /missing token specification.*LINKFDUSD/i,
    "A configured market without authoritative precision metadata must not reach runtime validation.",
  )
})



test("does not resolve market metadata for any preset when Grid is globally disabled", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "app-config-grid-presets-"))
  t.after(() => rm(directory, {
    recursive: true,
    force: true,
  }))
  const configPath = join(directory, "config.mjs")
  const config = createValidConfig()
  config.strategies.grid = {
    enabled: false,
    pairs: {
      FUTUREUSDT: {
        enabled: true,
        tradingEnvironment: "testnet",
      },
      LINKFDUSD: {
        enabled: false,
        broker: "binance",
        tradingEnvironment: "testnet",
        minRangePrice: "1",
        maxRangePrice: "2",
        levels: 20,
        investmentLimit: "100",
        fees: {
          makerRate: "0.001",
          takerRate: "0.001",
        },
      },
    },
  }
  await writeFile(configPath, createConfigModule(config), "utf8")
  const tokenSpecificationsPath = await writeTokenSpecifications({ directory })

  const loaded = await loadConfig({
    source: configPath,
    tokenSpecificationsPath,
  })
  assert.equal(loaded.strategies.grid.pairs.FUTUREUSDT.enabled, true,
    "A disabled strategy must preserve its operator preset without activating its market.")
  assert.equal(Object.hasOwn(loaded.strategies.grid.pairs.FUTUREUSDT, "pricePrecision"), false,
    "An inactive Grid preset must not require exchange precision metadata.")
  assert.equal(Object.hasOwn(loaded.strategies.grid.pairs.FUTUREUSDT, "quantityPrecision"), false,
    "An inactive Grid preset must not require exchange quantity metadata.")
  assert.equal(Object.hasOwn(loaded.strategies.grid.pairs.LINKFDUSD, "pricePrecision"), false,
    "Known Grid presets must also remain unresolved while the global strategy is disabled.")
  assert.equal(Object.hasOwn(loaded.strategies.grid.pairs.LINKFDUSD, "quantityPrecision"), false,
    "No Grid preset may trigger metadata resolution while the strategy is disabled.")
})

test("does not resolve or validate LPR markets when LPR is globally disabled", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "app-config-disabled-lpr-"))
  t.after(() => rm(directory, {
    recursive: true,
    force: true,
  }))
  const configPath = join(directory, "config.mjs")
  const config = createValidConfig()
  config.strategies["legacy-position-reducer"] = {
    enabled: false,
    pairs: {
      FUTUREUSDT: {
        enabled: true,
      },
    },
  }
  await writeFile(configPath, createConfigModule(config), "utf8")
  const tokenSpecificationsPath = await writeTokenSpecifications({ directory })

  const loaded = await loadConfig({
    source: configPath,
    tokenSpecificationsPath,
  })

  assert.equal(loaded.strategies["legacy-position-reducer"].enabled, false)
  assert.equal(loaded.strategies["legacy-position-reducer"].pairs.FUTUREUSDT.enabled, true)
  assert.equal(Object.hasOwn(loaded.strategies["legacy-position-reducer"].pairs.FUTUREUSDT, "pricePrecision"), false)
  assert.equal(Object.hasOwn(loaded.strategies["legacy-position-reducer"].pairs.FUTUREUSDT, "quantityPrecision"), false)
})

test("does not resolve or validate Coin Grabber markets when Coin Grabber is disabled", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "app-config-disabled-cg-"))
  t.after(() => rm(directory, {
    recursive: true,
    force: true,
  }))
  const configPath = join(directory, "config.mjs")
  const config = createValidConfig()
  config.strategies.CG_coinGrabber = {
    enabled: false,
    pairs: {
      FUTUREUSDT: {
        enabled: true,
      },
    },
  }
  await writeFile(configPath, createConfigModule(config), "utf8")
  const tokenSpecificationsPath = await writeTokenSpecifications({ directory })

  const loaded = await loadConfig({
    source: configPath,
    tokenSpecificationsPath,
  })

  assert.equal(loaded.strategies.CG_coinGrabber.enabled, false)
  assert.equal(loaded.strategies.CG_coinGrabber.pairs.FUTUREUSDT.enabled, true)
  assert.equal(Object.hasOwn(loaded.strategies.CG_coinGrabber.pairs.FUTUREUSDT, "pricePrecision"), false)
  assert.equal(Object.hasOwn(loaded.strategies.CG_coinGrabber.pairs.FUTUREUSDT, "quantityPrecision"), false)
})

test("does not resolve or validate Aggressive Coin Grabber markets when it is globally disabled", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "app-config-disabled-cg-aggressive-"))
  t.after(() => rm(directory, {
    recursive: true,
    force: true,
  }))
  const configPath = join(directory, "config.mjs")
  const config = createValidConfig()
  config.strategies.CG_coinGrabber.enabled = false
  config.strategies["GC-aggressive"] = {
    enabled: false,
    pairs: {
      FUTUREUSDT: {
        enabled: true,
      },
    },
  }
  await writeFile(configPath, createConfigModule(config), "utf8")
  const tokenSpecificationsPath = await writeTokenSpecifications({ directory })

  const loaded = await loadConfig({
    source: configPath,
    tokenSpecificationsPath,
  })

  assert.equal(loaded.strategies["GC-aggressive"].enabled, false,
    "Aggressive Coin Grabber must remain inactive under its own global switch.")
  assert.equal(loaded.strategies["GC-aggressive"].pairs.FUTUREUSDT.enabled, true,
    "Disabled strategy presets must be preserved without activating the strategy.")
  assert.equal(Object.hasOwn(loaded.strategies["GC-aggressive"].pairs.FUTUREUSDT, "pricePrecision"), false,
    "An inactive Aggressive preset must not require exchange price metadata.")
  assert.equal(Object.hasOwn(loaded.strategies["GC-aggressive"].pairs.FUTUREUSDT, "quantityPrecision"), false,
    "An inactive Aggressive preset must not require exchange quantity metadata.")
})

test("does not relax unknown disabled markets for non-Grid strategies", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "app-config-disabled-market-"))
  t.after(() => rm(directory, {
    recursive: true,
    force: true,
  }))
  const configPath = join(directory, "config.mjs")
  const config = createValidConfig()
  config.strategies.CG_coinGrabber.pairs.LINKFDUSD.enabled = false
  await writeFile(configPath, createConfigModule(config), "utf8")
  const tokenSpecificationsPath = await writeTokenSpecifications({
    directory,
    specifications: {},
  })

  await assert.rejects(
    loadConfig({
      source: configPath,
      tokenSpecificationsPath,
    }),
    /missing token specification.*LINKFDUSD/i,
    "Only unknown disabled Grid presets may omit token metadata.",
  )
})

test("resolves enabled Grid market precision from the shared token registry", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "app-config-grid-"))
  t.after(() => rm(directory, {
    recursive: true,
    force: true,
  }))
  const configPath = join(directory, "config.mjs")
  const config = createValidConfig()
  config.strategies.grid = {
    enabled: true,
    pairs: {
      HYPEUSDT: {
        enabled: true,
        broker: "binance",
        tradingEnvironment: "testnet",
        minRangePrice: "63",
        maxRangePrice: "73",
        levels: 20,
        investmentLimit: "500",
        fees: {
          makerRate: "0.001",
          takerRate: "0.001",
        },
      },
    },
  }
  await writeFile(configPath, createConfigModule(config), "utf8")
  const tokenSpecificationsPath = await writeTokenSpecifications({
    directory,
    specifications: {
      ...createTokenSpecifications(),
      HYPE: {
        baseAsset: "HYPE",
        markets: {
          HYPEUSDT: {
            quoteAsset: "USDT",
            pricePrecision: 2,
            quantityPrecision: 3,
          },
        },
      },
    },
  })

  const loaded = await loadConfig({
    source: configPath,
    tokenSpecificationsPath,
  })
  const pair = loaded.strategies.grid.pairs.HYPEUSDT

  assert.equal(pair.pricePrecision, 2)
  assert.equal(pair.quantityPrecision, 3)
})

test("synchronizes missing configured markets before strict pair resolution", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "app-config-market-sync-"))
  t.after(() => rm(directory, {
    recursive: true,
    force: true,
  }))
  const configPath = join(directory, "config.mjs")
  await writeFile(configPath, createConfigModule(createValidConfig()), "utf8")
  const tokenSpecificationsPath = await writeTokenSpecifications({
    directory,
    specifications: {},
  })
  const synchronizationCalls = []

  const config = await loadConfig({
    source: configPath,
    tokenSpecificationsPath,
    synchronizeMarketSpecifications: async ({ appConfig, missingSymbols, specificationPath }) => {
      synchronizationCalls.push({
        appConfig,
        missingSymbols,
        specificationPath,
      })
      await writeFile(specificationPath, JSON.stringify(createTokenSpecifications()), "utf8")
    },
  })

  assert.equal(synchronizationCalls.length, 1, "Missing metadata must trigger exactly one startup synchronization.")
  assert.deepEqual(synchronizationCalls[0].missingSymbols, ["LINKFDUSD"], "Synchronization must receive the exact missing configured markets.")
  assert.equal(synchronizationCalls[0].appConfig.strategies.CG_coinGrabber.pairs.LINKFDUSD.enabled, true, "The strategy config must be passed to the synchronization boundary.")
  assert.equal(config.strategies.CG_coinGrabber.pairs.LINKFDUSD.pricePrecision, 3, "The registry must be re-read and resolved after synchronization.")
})

test("rejects malformed token registry JSON with its source path", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "app-config-"))
  t.after(() => rm(directory, { recursive: true,
force: true }))
  const configPath = join(directory, "config.mjs")
  const tokenSpecificationsPath = join(directory, "token-specification.json")
  await writeFile(configPath, createConfigModule(createValidConfig()), "utf8")
  await writeFile(tokenSpecificationsPath, "{", "utf8")

  await assert.rejects(
    loadConfig({ source: configPath,
tokenSpecificationsPath }),
    (error) => error instanceof Error && error.message.includes(tokenSpecificationsPath),
    "Malformed token metadata must identify the file that prevented startup.",
  )
})

test("preserves the one-argument filesystem path API", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "app-config-"))
  t.after(() => rm(directory, { recursive: true,
force: true }))
  const configPath = join(directory, "config.mjs")
  await writeFile(configPath, createConfigModule(createValidConfig()), "utf8")

  const config = await loadConfig(configPath)
  assertAppConfigStructure(config)
})

test("reports a missing token registry path before configuration validation", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "app-config-"))
  t.after(() => rm(directory, { recursive: true,
force: true }))
  const configPath = join(directory, "config.mjs")
  const tokenSpecificationsPath = join(directory, "missing-token-specification.json")
  await writeFile(configPath, createConfigModule(createValidConfig()), "utf8")

  await assert.rejects(
    loadConfig({ source: configPath,
tokenSpecificationsPath }),
    (error) => error instanceof Error && error.message.includes(tokenSpecificationsPath),
    "A missing token registry must identify its expected path."
  )
})

test("rejects invalid loader options before importing the config module", async () => {
  await assert.rejects(
    loadConfig(null),
    /options.*file URL, path, or options object/i,
    "Invalid loader input must fail with a clear options error."
  )
  await assert.rejects(
    loadConfig({ tokenSpecificationsPath: 42 }),
    /tokenSpecificationsPath.*non-empty/i,
    "The registry path must be a non-empty string."
  )
})

test("reports the source path and preserves the syntax cause for malformed JavaScript", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "app-config-"))
  t.after(() => rm(directory, { recursive: true,
force: true }))
  const configPath = join(directory, "invalid.mjs")
  const tokenSpecificationsPath = await writeTokenSpecifications({ directory })
  await writeFile(configPath, "export const appConfig = {", "utf8")

  await assert.rejects(
    loadConfig({ source: configPath,
tokenSpecificationsPath }),
    (error) => error instanceof SyntaxError
      && error.message.includes(configPath)
      && error.cause instanceof SyntaxError,
    "Malformed ESM configuration must identify its source path and preserve the module parser cause.",
  )
})

test("reports a useful error when the config module does not exist", async () => {
  const missingPath = join(tmpdir(), "missing-harvester-config.mjs")
  await assert.rejects(
    loadConfig(missingPath),
    (error) => error instanceof Error && error.message.includes(missingPath),
    "A missing ESM config module must produce a path-specific load error.",
  )
})

test("rejects a module that does not export the named appConfig value", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "app-config-"))
  t.after(() => rm(directory, { recursive: true,
force: true }))
  const configPath = join(directory, "missing-export.mjs")
  const tokenSpecificationsPath = await writeTokenSpecifications({ directory })
  await writeFile(configPath, "export const otherConfig = {};", "utf8")

  await assert.rejects(
    loadConfig({ source: configPath,
tokenSpecificationsPath }),
    /must export a named appConfig/i,
    "A module without the required named appConfig value must fail clearly.",
  )
})

test("rejects structurally invalid named appConfig exports", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "app-config-"))
  t.after(() => rm(directory, { recursive: true,
force: true }))
  const configPath = join(directory, "invalid-shape.mjs")
  const tokenSpecificationsPath = await writeTokenSpecifications({ directory })
  await writeFile(configPath, createConfigModule({ strategies: {} }), "utf8")

  await assert.rejects(
    loadConfig({ source: configPath,
tokenSpecificationsPath }),
    /CG_coinGrabber/,
    "An ESM module with an invalid appConfig shape must fail runtime validation before startup.",
  )
})


test("resolves Legacy Position Reducer pair precision from the same token registry as CG", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "app-config-lpr-"))
  t.after(() => rm(directory, {
    recursive: true,
    force: true,
  }))
  const configPath = join(directory, "config.mjs")
  const config = createValidConfig()
  config.strategies["legacy-position-reducer"] = {
    enabled: true,
    pairs: {
      ZROUSDT: {
        enabled: true,
        tradingEnvironment: "testnet",
        enableVolatilityProtection: true,
        investmentLimit: "100",
        orderQuantity: "5",
        sellQuantity: 0.01,
        minProfit: 0.01,
        priceStepPercent: 0.05,
        fees: {
        makerRate: "0",
        takerRate: "0.001",
        },
        legacyPosition: {
          invested: 100,
          quantity: 50,
        },
      },
    },
  }
  await writeFile(configPath, createConfigModule(config), "utf8")
  const tokenSpecificationsPath = await writeTokenSpecifications({
    directory,
    specifications: {
      ...createTokenSpecifications(),
      ZRO: {
        baseAsset: "ZRO",
        markets: {
          ZROUSDT: {
            quoteAsset: "USDT",
            pricePrecision: 3,
            quantityPrecision: 1,
          },
        },
      },
    },
  })

  const loaded = await loadConfig({
    source: configPath,
    tokenSpecificationsPath,
  })
  const pair = loaded.strategies["legacy-position-reducer"].pairs.ZROUSDT

  assert.equal(pair.pricePrecision, 3, "LPR price precision must come from the shared token registry.")
  assert.equal(pair.quantityPrecision, 1, "LPR quantity precision must come from the shared token registry.")
  assert.equal(pair.legacyPosition.invested, 100, "The operator-declared original quote investment must be preserved.")
  assert.equal(pair.legacyPosition.quantity, 50, "The operator-declared original base quantity must be preserved.")
})
