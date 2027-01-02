import nodeTest from "node:test"
import assert from "node:assert/strict"
import { HARVESTER_EVENT_NAMES } from "../../application/events/event-names.js"
import { TRADING_ENVIRONMENTS } from "../../domain/trading-environment.js"
import { BROKER_IDS } from "../../shared/domain/broker-identifiers.js"
import { StrategyId } from "../../shared/domain/strategy-ids.js"
import { appConfig as defaultAppConfig } from "../../../config/index.js"
import { resolveHarvesterOptions } from "./resolve-harvester-options.js"
import { HarvesterAppConfigValidationError } from "../../domain/configuration/config-validation-error.js"

const test = (...args) => nodeTest(`[resolve-harvester-options.test.js] ${args[0]}`, ...args.slice(1))

const config = ({
  enabledSymbols = ["BTCUSDT"],
  conservative = true,
  aggressive = false,
} = {}) => ({
  strategies: {
    CG_coinGrabber: {
      enabled: true,
      settings: { conservative: { enabled: conservative },
        aggressive: { enabled: aggressive },
      },
      pairs: Object.fromEntries(enabledSymbols.map((symbol) => [symbol, { enabled: true,
tradingEnvironment: TRADING_ENVIRONMENTS.BOTH }])),
    },
  },
})

const createFixture = ({ cfg = config(), env = {} } = {}) => {
  const events = []
  return {
    events,
    input: {
      configSource: "test-config",
      loadConfig: async (source) => {
        assert.equal(source, "test-config", "The configured source must be passed to the config loader.")
        return cfg
      },
      env,
      eventPublisher: { publish: (event) => { events.push(event); return { ok: true } } },
      logger: {},
    },
  }
}

function legacyPositionReducerPair(overrides = {}) {
  return {
    enabled: true,
    tradingEnvironment: TRADING_ENVIRONMENTS.BOTH,
    enableVolatilityProtection: false,
    externalOrdersPolicy: "BLOCK",
    investmentLimit: "100",
    orderQuantity: "5",
    minProfit: 1,
    priceStepPercent: 1,
    fees: {
      makerRate: "0",
      takerRate: "0.001",
    },
    pricePrecision: 4,
    quantityPrecision: 4,
    legacyPosition: {
      invested: 50,
      quantity: 10,
    },
    sellQuantity: 5,
    ...overrides,
  }
}

test("selects CG and LPR markets independently while preserving strategy-owned pair maps", async () => {


  const cfg = {
    ...config({ enabledSymbols: ["BTCUSDT"] }),
    strategies: {
      ...config({ enabledSymbols: ["BTCUSDT"] }).strategies,
      "legacy-position-reducer": {
        enabled: true,
        pairs: {
          ETHUSDT: legacyPositionReducerPair(),
        },
      },
    },
  }
  const executionRoutes = [
    {
      strategyId: "CG_coinGrabber",
      symbol: "BTCUSDT",
    },
    {
      strategyId: "legacy-position-reducer",
      symbol: "ETHUSDT",
    },
  ]
  const executionSymbols = ["BTCUSDT", "ETHUSDT"]
  const fixture = createFixture({
    cfg,
    env: { TRADING_MODE: TRADING_ENVIRONMENTS.TESTNET },
  })
  const result = await resolveHarvesterOptions({
    ...fixture.input,
    executionSymbols,
    executionRoutes,
  })

  assert.deepEqual(Object.keys(result.appConfig.strategies.CG_coinGrabber.pairs), ["BTCUSDT"])
  assert.deepEqual(Object.keys(result.appConfig.strategies["legacy-position-reducer"].pairs), ["ETHUSDT"])
  assert.deepEqual(Object.keys(result.pairs), ["BTCUSDT", "ETHUSDT"])
  assert.deepEqual(result.marketSymbols, ["BTCUSDT", "ETHUSDT"])
  assert.deepEqual(result.executionSymbols, ["BTCUSDT", "ETHUSDT"])
  assert.deepEqual(result.executionRoutes, executionRoutes)
  assert.deepEqual(result.marketPriceStrategyIds, {
    BTCUSDT: "CG_coinGrabber",
    ETHUSDT: "legacy-position-reducer",
  }, "Resolved market-price diagnostics must retain the explicit execution owner for each market.")
})

test("keeps explicitly enabled LPR routes when process-restart recovery is disabled", async () => {
  const cfg = {
    ...config({ enabledSymbols: ["BTCUSDT"] }),
    components: {
      recovery: {
        enabled: false,
      },
    },
    strategies: {
      ...config({ enabledSymbols: ["BTCUSDT"] }).strategies,
      "legacy-position-reducer": {
        enabled: true,
        pairs: {
          ETHUSDT: legacyPositionReducerPair(),
        },
      },
    },
  }
  const fixture = createFixture({
    cfg,
    env: { TRADING_MODE: TRADING_ENVIRONMENTS.TESTNET },
  })
  const executionRoutes = [
    {
      strategyId: "CG_coinGrabber",
      symbol: "BTCUSDT",
    },
    {
      strategyId: "legacy-position-reducer",
      symbol: "ETHUSDT",
    },
  ]
  const result = await resolveHarvesterOptions({
    ...fixture.input,
    executionSymbols: ["BTCUSDT", "ETHUSDT"],
    executionRoutes,
  })

  assert.deepEqual(Object.keys(result.appConfig.strategies.CG_coinGrabber.pairs), ["BTCUSDT"],
    "Conservative configuration must remain unchanged.")
  assert.equal(result.appConfig.strategies["legacy-position-reducer"].enabled, true,
    "Process-restart recovery must not override the independent LPR enable key.")
  assert.deepEqual(Object.keys(result.appConfig.strategies["legacy-position-reducer"].pairs), ["ETHUSDT"],
    "An enabled LPR market must remain configured when process-restart recovery is off.")
  assert.deepEqual(Object.keys(result.legacyPositionReducerPairs), ["ETHUSDT"],
    "The explicitly routed LPR market must reach runtime composition.")
  assert.deepEqual(result.executionRoutes, executionRoutes,
    "Process-restart recovery must not filter strategy-owned execution routes.")
  assert.deepEqual(result.executionSymbols, ["BTCUSDT", "ETHUSDT"],
    "The provider must retain both enabled strategy markets.")
  assert.deepEqual(result.marketPriceStrategyIds, {
    BTCUSDT: "CG_coinGrabber",
    ETHUSDT: "legacy-position-reducer",
  }, "Market ownership must preserve the strategy owner for both markets.")
})

test("rejects conflicting volatility settings for a market routed to CG and LPR", async () => {
  const cfg = config({ enabledSymbols: ["BTCUSDT"] })
  cfg.strategies.CG_coinGrabber.pairs.BTCUSDT.enableVolatilityProtection = true
  cfg.strategies["legacy-position-reducer"] = {
    enabled: true,
    pairs: {
      BTCUSDT: legacyPositionReducerPair({ enableVolatilityProtection: false }),
    },
  }
  const fixture = createFixture({
    cfg,
    env: { TRADING_MODE: TRADING_ENVIRONMENTS.TESTNET },
  })

  await assert.rejects(
    resolveHarvesterOptions({
      ...fixture.input,
      executionSymbols: ["BTCUSDT"],
      executionRoutes: [
        {
          strategyId: "CG_coinGrabber",
          symbol: "BTCUSDT",
        },
        {
          strategyId: "legacy-position-reducer",
          symbol: "BTCUSDT",
        },
      ],
    }),
    /conflicting volatility protection settings for CG and LPR/i,
  )
})

test("ignores disabled LPR routes while retaining another enabled strategy", async () => {
  const fixture = createFixture({
    cfg: {
      ...config(),
      strategies: {
        ...config().strategies,
        "legacy-position-reducer": {
          enabled: false,
          pairs: {
            ETHUSDT: legacyPositionReducerPair(),
          },
        },
      },
    },
    env: { TRADING_MODE: TRADING_ENVIRONMENTS.TESTNET },
  })
  const result = await resolveHarvesterOptions({
    ...fixture.input,
    executionSymbols: ["BTCUSDT", "ETHUSDT"],
    executionRoutes: [
      {
        strategyId: "CG_coinGrabber",
        symbol: "BTCUSDT",
      },
      {
        strategyId: "legacy-position-reducer",
        symbol: "ETHUSDT",
      },
    ],
  })

  assert.deepEqual(result.executionRoutes, [{
    strategyId: "CG_coinGrabber",
    symbol: "BTCUSDT",
  }], "A disabled strategy route must be removed before provider runtime composition.")
  assert.deepEqual(result.legacyPositionReducerPairs, {},
    "A disabled LPR strategy must not receive an execution market.")
  assert.deepEqual(result.executionSymbols, ["BTCUSDT"],
    "The disabled LPR market must not remain in the provider's active execution-symbol set.")
})

test("resolves an LPR-only provider account without creating a Conservative execution route", async () => {
  const cfg = {
    ...config({ enabledSymbols: ["BTCUSDT"] }),
    strategies: {
      ...config({ enabledSymbols: ["BTCUSDT"] }).strategies,
      "legacy-position-reducer": {
        enabled: true,
        pairs: {
          ETHUSDT: legacyPositionReducerPair(),
        },
      },
    },
  }
  const fixture = createFixture({
    cfg,
    env: { TRADING_MODE: TRADING_ENVIRONMENTS.TESTNET },
  })
  const result = await resolveHarvesterOptions({
    ...fixture.input,
    executionSymbols: ["ETHUSDT"],
    executionRoutes: [{
      strategyId: "legacy-position-reducer",
      symbol: "ETHUSDT",
    }],
  })

  assert.deepEqual(result.conservativePairs, {}, "An LPR-only provider must not receive a synthetic Conservative market.")
  assert.deepEqual(Object.keys(result.legacyPositionReducerPairs), ["ETHUSDT"], "The LPR provider must receive only its explicitly routed LPR pair.")
  assert.deepEqual(Object.keys(result.pairs), ["ETHUSDT"], "The provider market map must contain the LPR market without adding it to CG.")
  assert.deepEqual(result.executionSymbols, ["ETHUSDT"], "The LPR route must remain executable on the selected provider.")
  assert.equal(result.tradingEnabled, true, "An enabled LPR route must not be disabled merely because this account has no CG route.")
  assert.deepEqual(result.marketPriceStrategyIds, {
    ETHUSDT: "legacy-position-reducer",
  }, "LPR-only market-price diagnostics must use the LPR execution route.")
})

test("rejects duplicate Conservative strategy routes before selecting runtime pairs", async () => {
  const fixture = createFixture({
    env: { TRADING_MODE: TRADING_ENVIRONMENTS.TESTNET },
  })

  await assert.rejects(
    resolveHarvesterOptions({
      ...fixture.input,
      executionSymbols: ["BTCUSDT"],
      executionRoutes: [
        {
          strategyId: "CG_coinGrabber",
          symbol: "BTCUSDT",
        },
        {
          strategyId: "CG_coinGrabber",
          symbol: "BTCUSDT",
        },
      ],
    }),
    /duplicate CG_coinGrabber market/i,
  )
})

test("requires an explicit TRADING_MODE before publishing validated configuration", async () => {
  const fixture = createFixture()
  await assert.rejects(
    resolveHarvesterOptions(fixture.input),
    (error) => error instanceof HarvesterAppConfigValidationError &&
      error.code === "HARVESTER_APP_CONFIG_VALIDATION_FAILED" &&
      error.context.configPath === "TRADING_MODE",
    "Missing exchange mode must stop startup before configuration is reported as validated.",
  )
  assert.equal(fixture.events.length, 0, "Invalid environment configuration must not publish config.validated.")
})

test("adds the validated TELEGRAM_USER_ID to the resolved operator allowlist", async () => {
  const cfg = {
    ...config(),
    operatorControl: { telegram: { enabled: true,
allowedUserIds: [] } },
  }
  const fixture = createFixture({ cfg,
env: { TRADING_MODE: TRADING_ENVIRONMENTS.TESTNET,
TELEGRAM_USER_ID: "123456789" } })
  const result = await resolveHarvesterOptions(fixture.input)
  assert.deepEqual(result.appConfig.operatorControl.telegram.allowedUserIds, ["123456789"])
  assert.deepEqual(cfg.operatorControl.telegram.allowedUserIds, [], "Resolving the environment ID must not mutate loaded configuration.")
})

test("rejects invalid TELEGRAM_USER_ID before publishing validated configuration", async () => {
  const fixture = createFixture({ env: { TRADING_MODE: TRADING_ENVIRONMENTS.TESTNET,
TELEGRAM_USER_ID: "not-a-number" } })
  await assert.rejects(
    resolveHarvesterOptions(fixture.input),
    (error) => error.code === "TELEGRAM_USER_ID_INVALID" && error.message.includes("TELEGRAM_USER_ID"),
  )
  assert.equal(fixture.events.length, 0, "Invalid Telegram identity must fail before config.validated is published.")
})

test("selects TESTNET and enables trading even when NODE_ENV is production", async () => {
  const fixture = createFixture({ env: { NODE_ENV: "production",
TRADING_MODE: TRADING_ENVIRONMENTS.TESTNET } })
  const result = await resolveHarvesterOptions(fixture.input)
  assert.equal(result.tradingEnabled, true, "An explicit TESTNET mode must enable trading.")
  assert.equal(result.brokerName, "binance", "Binance must be selected without a broker selector.")
  assert.equal(result.tradingMode, TRADING_ENVIRONMENTS.TESTNET, "NODE_ENV must not override TRADING_MODE.")
  assert.deepEqual(result.enabledSymbols, ["BTCUSDT"], "Only enabled market symbols must be returned.")
  assert.equal(fixture.events[0].name, HARVESTER_EVENT_NAMES.CONFIG_VALIDATED, "Successful validation must publish the lifecycle event.")
})

test("selects LIVE and enables trading even when NODE_ENV is development", async () => {
  const fixture = createFixture({ env: { NODE_ENV: "development",
TRADING_MODE: TRADING_ENVIRONMENTS.LIVE } })
  const result = await resolveHarvesterOptions(fixture.input)
  assert.equal(result.brokerName, "binance", "LIVE mode must use the fixed Binance broker.")
  assert.equal(result.tradingMode, TRADING_ENVIRONMENTS.LIVE, "NODE_ENV must not override the explicit LIVE mode.")
  assert.equal(result.tradingEnabled, true, "Selecting LIVE must enable real order execution.")
})

test("fingerprints effective per-market settings and publishes the matching enabled-market set", async () => {
  const cfg = config({ enabledSymbols: ["BTCUSDT", "ETHUSDT"] })
  cfg.strategies.CG_coinGrabber.pairs.BTCUSDT.investmentLimit = "100"
  cfg.strategies.CG_coinGrabber.pairs.ETHUSDT.enabled = false
  const fixture = createFixture({ cfg,
env: { TRADING_MODE: TRADING_ENVIRONMENTS.TESTNET } })
  const result = await resolveHarvesterOptions(fixture.input)

  assert.match(result.configurationFingerprint, /^[a-f0-9]{64}$/,
    "Effective strategy configuration must produce a deterministic SHA-256 fingerprint.")
  assert.equal(fixture.events[0].data.configurationFingerprint, result.configurationFingerprint,
    "The validated Journal event must carry the exact effective configuration fingerprint.")
  assert.deepEqual(fixture.events[0].data.enabledMarkets, result.enabledSymbols,
    "The recorded enabled-market set must match the runtime-selected markets.")

  const changedConfig = config({ enabledSymbols: ["BTCUSDT", "ETHUSDT"] })
  changedConfig.strategies.CG_coinGrabber.pairs.BTCUSDT.investmentLimit = "101"
  changedConfig.strategies.CG_coinGrabber.pairs.ETHUSDT.enabled = false
  const changed = await resolveHarvesterOptions(createFixture({
    cfg: changedConfig,
    env: { TRADING_MODE: TRADING_ENVIRONMENTS.TESTNET },
  }).input)
  assert.notEqual(changed.configurationFingerprint, result.configurationFingerprint,
    "Changing an effective per-market strategy setting must change the fingerprint.")
})

test("fails closed rather than fingerprinting secret-bearing strategy settings", async () => {
  const cfg = config()
  cfg.strategies.CG_coinGrabber.pairs.BTCUSDT.apiKey = "must-not-be-recorded"
  const fixture = createFixture({ cfg,
env: { TRADING_MODE: TRADING_ENVIRONMENTS.TESTNET } })
  await assert.rejects(
    resolveHarvesterOptions(fixture.input),
    (error) => error.code === "HARVESTER_EFFECTIVE_CONFIGURATION_INVALID",
    "A strategy configuration containing credentials must not be fingerprinted or reported as validated.",
  )
  assert.equal(fixture.events.length, 0, "Invalid evidence must fail before config.validated is published.")
})

test("rejects an invalid TRADING_MODE", async () => {
  const fixture = createFixture({ env: { TRADING_MODE: "production" } })
  await assert.rejects(
    resolveHarvesterOptions(fixture.input),
    (error) => error instanceof HarvesterAppConfigValidationError &&
      error.code === "HARVESTER_APP_CONFIG_VALIDATION_FAILED" &&
      error.context.configPath === "TRADING_MODE",
    "Only the exact supported exchange-mode values may pass startup validation.",
  )
})

test("selects only matching pairs and strips tradingEnvironment before runtime", async () => {
  const cfg = config({ enabledSymbols: ["BTCUSDT", "ETHUSDT", "DOGEUSDT"] })
  const { pairs } = cfg.strategies.CG_coinGrabber
  pairs.BTCUSDT.tradingEnvironment = TRADING_ENVIRONMENTS.TESTNET
  pairs.ETHUSDT.tradingEnvironment = TRADING_ENVIRONMENTS.LIVE
  pairs.DOGEUSDT.tradingEnvironment = TRADING_ENVIRONMENTS.BOTH
  pairs.DOGEUSDT.enabled = false

  const testnet = await resolveHarvesterOptions(createFixture({ cfg,
env: { TRADING_MODE: TRADING_ENVIRONMENTS.TESTNET } }).input)
  assert.deepEqual(Object.keys(testnet.pairs), ["BTCUSDT", "DOGEUSDT"], "TESTNET must include testnet-only and both pairs, but exclude live-only pairs.")
  assert.deepEqual(testnet.enabledSymbols, ["BTCUSDT"], "The enabled flag must remain independent of environment eligibility.")
  assert.equal(Object.hasOwn(testnet.pairs.BTCUSDT, "tradingEnvironment"), false, "The selector must be removed from runtime pair settings.")
  assert.equal(Object.hasOwn(testnet.appConfig.strategies.CG_coinGrabber.pairs.BTCUSDT, "tradingEnvironment"), false, "The effective appConfig must expose only the existing runtime pair shape.")
  assert.deepEqual(testnet.appConfig.strategies.CG_coinGrabber.pairs, testnet.pairs, "The effective appConfig and returned pairs must use the same filtered runtime map.")

  const live = await resolveHarvesterOptions(createFixture({ cfg,
env: { TRADING_MODE: TRADING_ENVIRONMENTS.LIVE } }).input)
  assert.deepEqual(Object.keys(live.pairs), ["ETHUSDT", "DOGEUSDT"], "LIVE must include live-only and both pairs, but exclude testnet-only pairs.")
  assert.deepEqual(live.enabledSymbols, ["ETHUSDT"], "Disabled both-environment pairs must remain configured but not become enabled.")
  assert.notEqual(testnet.configurationFingerprint, live.configurationFingerprint,
    "The fingerprint must reflect the effective trading-mode-filtered strategy configuration.")
  assert.equal(Object.hasOwn(live.pairs.ETHUSDT, "tradingEnvironment"), false, "LIVE runtime pair settings must also omit the selector.")
})

test("does not fall back when no pair matches TRADING_MODE", async () => {
  const cfg = config()
  cfg.strategies.CG_coinGrabber.pairs.BTCUSDT.tradingEnvironment = TRADING_ENVIRONMENTS.LIVE
  await assert.rejects(
    resolveHarvesterOptions(createFixture({ cfg,
env: { TRADING_MODE: TRADING_ENVIRONMENTS.TESTNET } }).input),
    /No CG_coinGrabber pairs configured for TRADING_MODE=testnet/i,
    "A mode with no eligible pairs must fail instead of falling back to the other environment.",
  )
})

test("rejects a pair without an explicit tradingEnvironment before startup", async () => {
  const cfg = config()
  delete cfg.strategies.CG_coinGrabber.pairs.BTCUSDT.tradingEnvironment
  await assert.rejects(
    resolveHarvesterOptions(createFixture({ cfg,
env: { TRADING_MODE: TRADING_ENVIRONMENTS.TESTNET } }).input),
    /tradingEnvironment/i,
    "Runtime pair selection must not infer an environment for an incomplete supplied config.",
  )
})

test("rejects configurations without an enabled pair", async () => {
  const cfg = config({ enabledSymbols: ["BTCUSDT"] })
  cfg.strategies.CG_coinGrabber.pairs.BTCUSDT.enabled = false
  const fixture = createFixture({
    cfg,
    env: { TRADING_MODE: TRADING_ENVIRONMENTS.TESTNET },
  })
  await assert.rejects(
    resolveHarvesterOptions(fixture.input),
    (error) => error.code === "HARVESTER_EFFECTIVE_CONFIGURATION_INVALID" &&
      error.expected === "at least one enabled market",
    "Trading must not start when the strategy has no enabled market.",
  )
})

test("rejects invalid strategy flags", async () => {
  const aggressive = createFixture({
    cfg: config({ aggressive: true }),
    env: { TRADING_MODE: TRADING_ENVIRONMENTS.TESTNET },
  })
  await assert.rejects(resolveHarvesterOptions(aggressive.input), /Aggressive strategy is disabled and deferred/)
  const conservative = createFixture({
    cfg: config({ conservative: false }),
    env: { TRADING_MODE: TRADING_ENVIRONMENTS.TESTNET },
  })
  await assert.rejects(resolveHarvesterOptions(conservative.input), /Conservative strategy must remain enabled/)
})


test("resolves LPR-only provider routes when Conservative has no configured markets", async () => {
  const cfg = {
    ...config({ enabledSymbols: [] }),
    strategies: {
      ...config({ enabledSymbols: [] }).strategies,
      "legacy-position-reducer": {
        enabled: true,
        pairs: {
          ETHUSDT: legacyPositionReducerPair(),
        },
      },
    },
  }
  const fixture = createFixture({
    cfg,
    env: { TRADING_MODE: TRADING_ENVIRONMENTS.TESTNET },
  })
  const result = await resolveHarvesterOptions({
    ...fixture.input,
    executionSymbols: ["ETHUSDT"],
    executionRoutes: [{
      strategyId: "legacy-position-reducer",
      symbol: "ETHUSDT",
    }],
  })

  assert.deepEqual(result.conservativePairs, {})
  assert.deepEqual(result.legacyPositionReducerPairs, { ETHUSDT: Object.fromEntries(Object.entries(legacyPositionReducerPair()).filter(([key]) => key !== "tradingEnvironment")) })
  assert.deepEqual(result.pairs, result.legacyPositionReducerPairs)
  assert.equal(result.tradingEnabled, true)
})


test("does not assign a strategy owner when both strategies explicitly route the same market", async () => {
  const cfg = {
    ...config(),
    strategies: {
      ...config().strategies,
      "legacy-position-reducer": {
        enabled: true,
        pairs: {
          BTCUSDT: legacyPositionReducerPair(),
        },
      },
    },
  }
  const fixture = createFixture({
    cfg,
    env: { TRADING_MODE: TRADING_ENVIRONMENTS.TESTNET },
  })
  const result = await resolveHarvesterOptions({
    ...fixture.input,
    executionSymbols: ["BTCUSDT"],
    executionRoutes: [
      {
        strategyId: "CG_coinGrabber",
        symbol: "BTCUSDT",
      },
      {
        strategyId: "legacy-position-reducer",
        symbol: "BTCUSDT",
      },
    ],
  })

  assert.deepEqual(result.marketPriceStrategyIds, {
    BTCUSDT: null,
  }, "A market with multiple execution owners must remain unattributed rather than choosing CG or LPR.")
})

test("retains CG ownership for the legacy single-strategy route", async () => {
  const result = await resolveHarvesterOptions(createFixture({
    env: { TRADING_MODE: TRADING_ENVIRONMENTS.TESTNET },
  }).input)

  assert.deepEqual(result.marketPriceStrategyIds, {
    BTCUSDT: "CG_coinGrabber",
  }, "The existing CG-only startup path must keep its canonical strategy attribution.")
})

test("resolves the configured default LINEA and ARB LPR markets when CG process recovery is disabled", async () => {
  const cfg = structuredClone(defaultAppConfig)
  cfg.strategies.grid = {
    enabled: false,
    pairs: {},
  }
  cfg.components = {
    ...cfg.components,
    recovery: { enabled: true },
  }
  const executionRoutes = [
    {
      strategyId: "legacy-position-reducer",
      symbol: "LINEAUSDT",
    },
    {
      strategyId: "legacy-position-reducer",
      symbol: "ARBUSDT",
    },
  ]
  const fixture = createFixture({
    cfg,
    env: {
      TRADING_MODE: TRADING_ENVIRONMENTS.TESTNET,
      TELEGRAM_USER_ID: "123456789",
    },
  })
  const result = await resolveHarvesterOptions({
    ...fixture.input,
    executionSymbols: ["LINEAUSDT", "ARBUSDT"],
    executionRoutes,
    marketDataSymbols: ["LINEAUSDT", "ARBUSDT"],
  })

  assert.equal(result.appConfig.strategies["legacy-position-reducer"].enabled, true,
    "The default enabled LPR strategy must remain enabled with CG process recovery disabled.")
  assert.deepEqual(Object.keys(result.legacyPositionReducerPairs), ["LINEAUSDT", "ARBUSDT"],
    "Both default TESTNET LPR markets must survive configuration resolution.")
  assert.deepEqual(result.executionRoutes, executionRoutes,
    "The exact LPR strategy/market routes must be retained.")
  assert.deepEqual(result.executionSymbols, ["LINEAUSDT", "ARBUSDT"],
    "The resolved provider market set must retain both LPR markets.")
  assert.deepEqual(result.enabledSymbols, ["ARBUSDT", "LINEAUSDT"],
    "Runtime configuration evidence must include both enabled LPR markets.")
})

test("rejects enabled LPR configuration when provider execution routes are missing", async () => {
  const baseConfig = config({ enabledSymbols: ["BTCUSDT"] })
  const cfg = {
    ...baseConfig,
    strategies: {
      ...baseConfig.strategies,
      "legacy-position-reducer": {
        enabled: true,
        pairs: { ETHUSDT: legacyPositionReducerPair() },
      },
    },
  }
  const fixture = createFixture({
    cfg,
    env: { TRADING_MODE: TRADING_ENVIRONMENTS.TESTNET },
  })

  await assert.rejects(
    () => resolveHarvesterOptions({
      ...fixture.input,
      executionSymbols: ["BTCUSDT"],
    }),
    /Enabled LPR markets require explicit strategy\/market execution routes/,
    "Enabled LPR markets must fail closed instead of silently disappearing when provider routes are absent.",
  )
})

test("keeps enabled LPR execution routes when CG process recovery is disabled", async () => {
  const conservativeSymbols = ["ADAUSDT", "DOGEUSDT", "LINKUSDT", "ZROUSDT"]
  const legacyPositionReducerSymbols = ["LINEAUSDT", "ARBUSDT"]
  const baseConfig = config({ enabledSymbols: conservativeSymbols })
  const cfg = {
    ...baseConfig,
    // CG process recovery is disabled independently; LPR still requires the application master switch ON.
    components: { recovery: { enabled: true } },
    strategies: {
      ...baseConfig.strategies,
      CG_coinGrabber: {
        ...baseConfig.strategies.CG_coinGrabber,
        settings: {
          ...baseConfig.strategies.CG_coinGrabber.settings,
          recovery: { enabled: false },
        },
      },
      "legacy-position-reducer": {
        enabled: true,
        pairs: Object.fromEntries(legacyPositionReducerSymbols.map((symbol) => [
          symbol,
          legacyPositionReducerPair(),
        ])),
      },
    },
  }
  const fixture = createFixture({
    cfg,
    env: { TRADING_MODE: TRADING_ENVIRONMENTS.TESTNET },
  })
  const executionRoutes = [
    ...conservativeSymbols.map((symbol) => ({
      strategyId: "CG_coinGrabber",
      symbol,
    })),
    ...legacyPositionReducerSymbols.map((symbol) => ({
      strategyId: "legacy-position-reducer",
      symbol,
    })),
  ]
  const executionSymbols = [...conservativeSymbols, ...legacyPositionReducerSymbols]
  const result = await resolveHarvesterOptions({
    ...fixture.input,
    executionSymbols,
    executionRoutes,
  })

  assert.equal(result.appConfig.strategies["legacy-position-reducer"].enabled, true,
    "The CG process-recovery switch must not disable the independent LPR strategy.")
  assert.deepEqual(Object.keys(result.appConfig.strategies["legacy-position-reducer"].pairs), legacyPositionReducerSymbols,
    "The enabled LPR market must remain in the effective runtime configuration.")
  assert.deepEqual(Object.keys(result.legacyPositionReducerPairs), legacyPositionReducerSymbols,
    "The LPR market must survive strategy pair resolution.")
  assert.deepEqual(result.executionRoutes, executionRoutes,
    "The provider's CG and LPR execution routes must both be retained.")
  assert.deepEqual(result.executionSymbols, executionSymbols,
    "The provider's CG and LPR execution symbols must both be retained.")
  assert.deepEqual(result.enabledSymbols, [...conservativeSymbols, ...legacyPositionReducerSymbols].sort(),
    "Configuration evidence must include enabled markets from both strategies.")
})


test("normalizes historical Recovery Seller execution routes to the canonical LPR identity", async () => {
  const base = config({ enabledSymbols: ["BTCUSDT"] })
  const cfg = {
    ...base,
    strategies: {
      ...base.strategies,
      "legacy-position-reducer": {
        enabled: true,
        pairs: {
          ETHUSDT: legacyPositionReducerPair(),
        },
      },
    },
  }
  const fixture = createFixture({
    cfg,
    env: { TRADING_MODE: TRADING_ENVIRONMENTS.TESTNET },
  })
  const result = await resolveHarvesterOptions({
    ...fixture.input,
    executionSymbols: ["ETHUSDT"],
    executionRoutes: [{
      strategyId: "RS_recoverySeller",
      symbol: "ETHUSDT",
    }],
  })

  assert.deepEqual(result.executionRoutes, [{
    strategyId: "legacy-position-reducer",
    symbol: "ETHUSDT",
  }], "Historical route IDs must normalize before runtime routing and diagnostics.")
  assert.deepEqual(result.marketPriceStrategyIds, {
    ETHUSDT: "legacy-position-reducer",
  }, "New runtime market ownership must publish the canonical LPR identity.")
})


test("promotes LPR order traces to terminal WARN only when DEBUG_LPR_SELL_ORDER is exactly enabled", async () => {
  const fixture = createFixture({
    env: {
      TRADING_MODE: TRADING_ENVIRONMENTS.TESTNET,
      DEBUG_LPR_SELL_ORDER: "enabled",
    },
  })
  const result = await resolveHarvesterOptions(fixture.input)

  assert.equal(result.promoteLprSellOrderTraceToWarn, true,
    "The explicit diagnostic flag must promote only sanitized LPR traces to terminal WARN.")
})

test("keeps LPR order trace promotion disabled for other DEBUG_LPR_SELL_ORDER values", async () => {
  for (const value of [undefined, "true", "disabled"]) {
    const env = {
      TRADING_MODE: TRADING_ENVIRONMENTS.TESTNET,
      ...(value === undefined ? {} : { DEBUG_LPR_SELL_ORDER: value }),
    }
    const result = await resolveHarvesterOptions(createFixture({ env }).input)

    assert.equal(result.promoteLprSellOrderTraceToWarn, false,
      "Only the exact value 'enabled' may promote LPR traces to terminal WARN.")
  }
})


test("resolves explicitly enabled Grid markets through their TESTNET execution routes", async () => {
  const baseConfig = config({ enabledSymbols: ["BTCUSDT"] })
  const cfg = {
    ...baseConfig,
    strategies: {
      ...baseConfig.strategies,
      [StrategyId.GRID]: {
        enabled: true,
        pairs: {
          BTCUSDT: {
            enabled: true,
            broker: BROKER_IDS.BINANCE,
            tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
            minRangePrice: 70000,
            maxRangePrice: 130000,
            levels: 20,
            amount: 100,
            makerFee: 0.001,
            takerFee: 0.001,
            precision: 5,
            pricePrecision: 2,
            quantityPrecision: 5,
          },
        },
      },
    },
  }
  const fixture = createFixture({
    cfg,
    env: { TRADING_MODE: TRADING_ENVIRONMENTS.TESTNET },
  })
  const result = await resolveHarvesterOptions({
    ...fixture.input,
    executionSymbols: ["BTCUSDT"],
    executionRoutes: [{
      strategyId: StrategyId.GRID,
      symbol: "BTCUSDT",
    }],
  })

  assert.deepEqual(Object.keys(result.gridPairs), ["BTCUSDT"],
    "Only the explicitly routed Grid market must enter the Grid runtime configuration.")
  assert.equal(result.gridPairs.BTCUSDT.enabled, true,
    "The enabled pair must remain enabled after environment and route resolution.")
  assert.equal(result.gridPairs.BTCUSDT.broker, BROKER_IDS.BINANCE,
    "Grid execution must retain the configured neutral broker selection.")
  assert.equal(result.gridPairs.BTCUSDT.externalOrdersPolicy, "ignore",
    "Grid must default to ignoring unrelated manual/external orders.")
  assert.deepEqual(result.executionRoutes, [{
    strategyId: StrategyId.GRID,
    symbol: "BTCUSDT",
  }], "The provider boundary must receive the canonical Grid execution route.")
})


function createMultiStrategyDiagnosticsFixture() {
  const baseConfig = config({ enabledSymbols: ["BTCUSDT"] })
  const cfg = {
    ...baseConfig,
    strategies: {
      ...baseConfig.strategies,
      [StrategyId.LEGACY_POSITION_REDUCER]: {
        enabled: true,
        pairs: { ETHUSDT: legacyPositionReducerPair() },
      },
      [StrategyId.GRID]: {
        enabled: true,
        pairs: {
          SOLUSDT: {
            enabled: true,
            broker: BROKER_IDS.BINANCE,
            tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
            minRangePrice: 100,
            maxRangePrice: 200,
            levels: 10,
            amount: 100,
            precision: 4,
            pricePrecision: 2,
            quantityPrecision: 4,
          },
        },
      },
    },
  }
  const fixture = createFixture({
    cfg,
    env: { TRADING_MODE: TRADING_ENVIRONMENTS.TESTNET },
  })
  let startupLog
  fixture.input.logger = {
    system: (entry) => { startupLog = entry },
  }
  return {
    fixture,
    getStartupLog: () => startupLog,
  }
}

test("logs the active strategy IDs and effective markets instead of a Conservative-only mode label", async () => {
  const { fixture, getStartupLog } = createMultiStrategyDiagnosticsFixture()
  await resolveHarvesterOptions({
    ...fixture.input,
    executionSymbols: ["BTCUSDT", "ETHUSDT", "SOLUSDT"],
    executionRoutes: [
      {
        strategyId: StrategyId.COIN_GRABBER,
        symbol: "BTCUSDT",
      },
      {
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
        symbol: "ETHUSDT",
      },
      {
        strategyId: StrategyId.GRID,
        symbol: "SOLUSDT",
      },
    ],
  })
  const startupLog = getStartupLog()
  assert.deepEqual(startupLog.enabledStrategies, [
    {
      strategyId: StrategyId.COIN_GRABBER,
      markets: ["BTCUSDT"],
    },
    {
      strategyId: StrategyId.GRID,
      markets: ["SOLUSDT"],
    },
    {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      markets: ["ETHUSDT"],
    },
  ])
  assert.equal(Object.hasOwn(startupLog, "strategyMode"), false)
  assert.equal(fixture.events[0].data.strategyMode, "conservative")
})
