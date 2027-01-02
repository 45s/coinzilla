import assert from "node:assert/strict"
import test from "node:test"
import { appConfig } from "../../../config/index.js"
import { applyHarvesterComponentEnvironmentOverrides } from "../config/apply-harvester-component-environment-overrides.js"
import { StrategyId } from "../../shared/domain/strategy-ids.js"
import { BROKER_IDS } from "../../shared/domain/broker-identifiers.js"
import { PROVIDER_TYPES } from "./provider-types.js"
import { TRADING_ENVIRONMENTS } from "../../domain/trading-environment.js"
import {
  EXECUTION_ROUTING_ERROR_CODES,
  ExecutionRoutingError,
  resolveExecutionRoutesByProvider,
  resolveExecutionSymbolsByProvider,
} from "./resolve-execution-symbols-by-provider.js"

const providers = [
  {
    providerInstanceId: "binance-testnet-primary",
    providerType: PROVIDER_TYPES.BINANCE,
    environment: TRADING_ENVIRONMENTS.TESTNET,
  },
  {
    providerInstanceId: "binance-live-secondary",
    providerType: PROVIDER_TYPES.BINANCE,
    environment: TRADING_ENVIRONMENTS.LIVE,
  },
]

const pairs = {
  BTCUSDT: {
    enabled: true,
    tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
  },
  ETHUSDT: {
    enabled: true,
    tradingEnvironment: TRADING_ENVIRONMENTS.LIVE,
  },
  SOLUSDT: {
    enabled: false,
    tradingEnvironment: TRADING_ENVIRONMENTS.BOTH,
  },
}

function createAppConfig(overrides = {}) {
  return {
    strategies: {
      CG_coinGrabber: {
        pairs,
      },
    },
    ...overrides,
  }
}

function createRoutes() {
  return [
    {
      strategyId: StrategyId.COIN_GRABBER,
      symbol: "BTCUSDT",
      providerInstanceId: "binance-testnet-primary",
    },
    {
      strategyId: StrategyId.COIN_GRABBER,
      symbol: "ETHUSDT",
      providerInstanceId: "binance-live-secondary",
    },
  ]
}

test("preserves the legacy single-provider route for markets eligible in its environment", () => {
  const result = resolveExecutionSymbolsByProvider({
    appConfig: createAppConfig(),
    providers: [providers[0]],
  })

  assert.deepEqual([...result], [
    ["binance-testnet-primary", ["BTCUSDT"]],
  ], "Legacy single-provider startup must keep routing eligible enabled markets to its existing Binance instance")
})

test("honors the admitted broker selector in legacy single-provider mode", () => {
  const selectedConfig = createAppConfig({
    strategies: {
      CG_coinGrabber: {
        pairs: {
          BTCUSDT: {
            enabled: true,
            tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
            broker: BROKER_IDS.BINANCE,
          },
        },
      },
    },
  })
  const result = resolveExecutionRoutesByProvider({
    appConfig: selectedConfig,
    providers: [providers[0]],
  })

  assert.deepEqual([...result], [[
    "binance-testnet-primary",
    [{
      strategyId: StrategyId.COIN_GRABBER,
      symbol: "BTCUSDT",
    }],
  ]])
})

test("rejects a broker selector that conflicts with the legacy single provider", () => {
  const selectedConfig = createAppConfig({
    strategies: {
      CG_coinGrabber: {
        pairs: {
          BTCUSDT: {
            enabled: true,
            tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
            broker: "bitunix",
          },
        },
      },
    },
  })

  assert.throws(
    () => resolveExecutionRoutesByProvider({
      appConfig: selectedConfig,
      providers: [providers[0]],
    }),
    (error) => {
      assert.ok(error instanceof ExecutionRoutingError)
      assert.equal(error.name, "ExecutionRoutingError")
      assert.equal(error.code, EXECUTION_ROUTING_ERROR_CODES.BROKER_PROVIDER_NOT_FOUND)
      assert.deepEqual(error.context, {
        strategyId: StrategyId.COIN_GRABBER,
        symbol: "BTCUSDT",
        selectedBroker: "bitunix",
        marketEnvironment: TRADING_ENVIRONMENTS.TESTNET,
      })
      assert.equal(Object.isFrozen(error.context), true)
      return true
    },
  )
})

test("rejects unsupported broker selectors instead of treating them as provider types", () => {
  const selectedConfig = createAppConfig({
    strategies: {
      CG_coinGrabber: {
        pairs: {
          BTCUSDT: {
            enabled: true,
            tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
            broker: "unknown-exchange",
          },
        },
      },
    },
  })

  assert.throws(
    () => resolveExecutionRoutesByProvider({
      appConfig: selectedConfig,
      providers: [{
        providerInstanceId: "unknown-testnet-primary",
        providerType: "unknown-exchange",
        environment: TRADING_ENVIRONMENTS.TESTNET,
      }],
    }),
    /no configured provider instance.*unknown-exchange/i,
  )
})

test("filters a broker selector when its market belongs to another trading environment", () => {
  const selectedConfig = createAppConfig({
    strategies: {
      CG_coinGrabber: {
        pairs: {
          BTCUSDT: {
            enabled: true,
            tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
            broker: BROKER_IDS.BINANCE,
          },
          ETHUSDT: {
            enabled: true,
            tradingEnvironment: TRADING_ENVIRONMENTS.LIVE,
            broker: BROKER_IDS.BINANCE,
          },
        },
      },
    },
  })

  const result = resolveExecutionRoutesByProvider({
    appConfig: selectedConfig,
    providers: [providers[1]],
  })

  assert.deepEqual([...result], [[
    "binance-live-secondary",
    [{
      strategyId: StrategyId.COIN_GRABBER,
      symbol: "ETHUSDT",
    }],
  ]], "A matching broker in another environment must be filtered while eligible markets still route to the provider")
})

test("selects provider accounts from each strategy market broker field", () => {
  const selectedConfig = createAppConfig({
    strategies: {
      CG_coinGrabber: {
        pairs: {
          BTCUSDT: {
            enabled: true,
            tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
            broker: BROKER_IDS.BINANCE,
          },
          ETHUSDT: {
            enabled: true,
            tradingEnvironment: TRADING_ENVIRONMENTS.LIVE,
            broker: BROKER_IDS.BINANCE,
          },
        },
      },
    },
  })

  const result = resolveExecutionRoutesByProvider({
    appConfig: selectedConfig,
    providers,
  })

  assert.deepEqual([...result], [
    [
      "binance-testnet-primary",
      [{
        strategyId: StrategyId.COIN_GRABBER,
        symbol: "BTCUSDT",
      }],
    ],
    [
      "binance-live-secondary",
      [{
        strategyId: StrategyId.COIN_GRABBER,
        symbol: "ETHUSDT",
      }],
    ],
  ], "Each market must resolve to the admitted broker account matching its configured environment")
})

test("selects the admitted broker independently for Legacy Position Reducer markets", () => {
  const selectedConfig = {
    strategies: {
      "legacy-position-reducer": {
        enabled: true,
        pairs: {
          ADAUSDT: {
            enabled: true,
            tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
            broker: BROKER_IDS.BINANCE,
          },
        },
      },
    },
  }
  const result = resolveExecutionRoutesByProvider({
    appConfig: selectedConfig,
    providers: [providers[0]],
  })

  assert.deepEqual([...result], [[
    "binance-testnet-primary",
    [{
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      symbol: "ADAUSDT",
    }],
  ]], "LPR must use the broker selected by its own market configuration without creating a CG route")
})

test("routes enabled Grid markets through the shared provider account", () => {
  const selectedConfig = {
    strategies: {
      [StrategyId.GRID]: {
        enabled: true,
        pairs: {
          GRIDUSDT: {
            enabled: true,
            broker: BROKER_IDS.BINANCE,
            tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
          },
        },
      },
    },
  }
  const result = resolveExecutionRoutesByProvider({
    appConfig: selectedConfig,
    providers: [providers[0]],
  })
  assert.deepEqual([...result], [[
    "binance-testnet-primary",
    [{
      strategyId: StrategyId.GRID,
      symbol: "GRIDUSDT",
    }],
  ]])
})

test("rejects a market broker selector when no matching provider account exists", () => {
  assert.throws(
    () => resolveExecutionRoutesByProvider({
      appConfig: createAppConfig({
        strategies: {
          CG_coinGrabber: {
            pairs: {
              BTCUSDT: {
                enabled: true,
                tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
                broker: "bitunix",
              },
            },
          },
        },
      }),
      providers: [providers[0]],
    }),
    /no configured provider instance.*bitunix/i,
    "A broker selector must never fall back to the only configured account of another provider",
  )
})

test("rejects ambiguous market broker selectors when multiple accounts match", () => {
  assert.throws(
    () => resolveExecutionRoutesByProvider({
      appConfig: createAppConfig({
        strategies: {
          CG_coinGrabber: {
            pairs: {
              BTCUSDT: {
                enabled: true,
                tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
                broker: BROKER_IDS.BINANCE,
              },
            },
          },
        },
      }),
      providers: [
        providers[0],
        {
          ...providers[0],
          providerInstanceId: "binance-testnet-secondary",
          accountId: "secondary",
        },
      ],
    }),
    /ambiguous.*binance/i,
    "A broker selector must not choose an arbitrary account when multiple accounts share a provider type",
  )
})

test("rejects explicit execution routes that disagree with a market broker selector", () => {
  assert.throws(
    () => resolveExecutionRoutesByProvider({
      appConfig: createAppConfig({
        strategies: {
          CG_coinGrabber: {
            pairs: {
              BTCUSDT: {
                enabled: true,
                tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
                broker: "bitunix",
              },
              ETHUSDT: {
                enabled: true,
                tradingEnvironment: TRADING_ENVIRONMENTS.LIVE,
              },
            },
          },
        },
        executionRouting: {
          routes: createRoutes(),
        },
      }),
      providers,
    }),
    /conflicts with selected broker bitunix/i,
    "An explicit route cannot silently override the strategy market's broker selection",
  )
})

test("resolves every enabled strategy-market route to exactly one configured provider instance", () => {
  const result = resolveExecutionSymbolsByProvider({
    appConfig: createAppConfig({
      executionRouting: { routes: createRoutes() },
    }),
    providers,
  })

  assert.deepEqual([...result], [
    ["binance-testnet-primary", ["BTCUSDT"]],
    ["binance-live-secondary", ["ETHUSDT"]],
  ], "Each execution account must receive only the markets explicitly assigned to it")
})

test("routes enabled LPR markets through explicit provider assignments and deduplicates shared market subscriptions", () => {
  const legacyPositionReducerPairs = {
    BTCUSDT: {
      enabled: true,
      tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
    },
    DOGEUSDT: {
      enabled: true,
      tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
    },
  }
  const routes = [
    ...createRoutes(),
    {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      symbol: "BTCUSDT",
      providerInstanceId: "binance-testnet-primary",
    },
    {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      symbol: "DOGEUSDT",
      providerInstanceId: "binance-testnet-primary",
    },
  ]
  const result = resolveExecutionSymbolsByProvider({
    appConfig: {
      ...createAppConfig({
        strategies: {
          CG_coinGrabber: {
            pairs,
          },
          "legacy-position-reducer": {
            enabled: true,
            pairs: legacyPositionReducerPairs,
          },
        },
        executionRouting: {
          routes,
        },
      }),
      components: { recovery: { enabled: false } },
    },
    providers,
  })

  assert.deepEqual([...result], [
    ["binance-testnet-primary", ["BTCUSDT", "DOGEUSDT"]],
    ["binance-live-secondary", ["ETHUSDT"]],
  ], "A provider subscribes to each market once even when CG and LPR both have explicit routes for that market")
})

test("rejects an LPR route unless LPR is explicitly enabled and the market is enabled", () => {
  const route = {
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    symbol: "BTCUSDT",
    providerInstanceId: "binance-testnet-primary",
  }
  assert.throws(
    () => resolveExecutionSymbolsByProvider({
      appConfig: createAppConfig({
        executionRouting: { routes: [...createRoutes(), route] },
      }),
      providers,
    }),
    /disabled|not enabled|unsupported strategy/i,
    "An LPR route must never implicitly enable RS or adopt the CG pair configuration",
  )
})

test("infers the enabled LPR-only route in legacy single-provider TESTNET mode", () => {
  const result = resolveExecutionRoutesByProvider({
    appConfig: {
      strategies: {
        "legacy-position-reducer": {
          enabled: true,
          pairs: {
            LINEAUSDT: {
              enabled: true,
              tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
            },
          },
        },
      },
    },
    providers: [providers[0]],
  })
  assert.deepEqual([...result], [[
    "binance-testnet-primary",
    [{
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      symbol: "LINEAUSDT",
    }],
  ]], "LPR-only legacy mode must infer the single configured TESTNET provider without requiring explicit routing")
})

test("rejects multi-provider configuration without an explicit execution route table", () => {
  assert.throws(
    () => resolveExecutionSymbolsByProvider({
      appConfig: createAppConfig(),
      providers,
    }),
    /broker on enabled market/,
    "Multi-provider execution must never infer a default provider or fall back to the first account",
  )
})

test("rejects an enabled strategy-market pair without an execution route", () => {
  assert.throws(
    () => resolveExecutionSymbolsByProvider({
      appConfig: createAppConfig({
        executionRouting: {
          routes: [createRoutes()[0]],
        },
      }),
      providers,
    }),
    /missing enabled strategy-market routes.*ETHUSDT/i,
    "Every enabled market must be routed before any provider can connect or submit an order",
  )
})

test("rejects duplicate strategy-market routes", () => {
  const routes = createRoutes()
  routes.push({ ...routes[0],
  providerInstanceId: "binance-live-secondary" })

  assert.throws(
    () => resolveExecutionSymbolsByProvider({
      appConfig: createAppConfig({ executionRouting: { routes } }),
      providers,
    }),
    /duplicate route.*CG_coinGrabber.*BTCUSDT/i,
    "A strategy-market key cannot be assigned to two execution accounts",
  )
})

test("rejects unknown provider instances and environment-incompatible routes", () => {
  assert.throws(
    () => resolveExecutionSymbolsByProvider({
      appConfig: createAppConfig({
        executionRouting: {
          routes: [
            { ...createRoutes()[0],
  providerInstanceId: "missing-account" },
            createRoutes()[1],
          ],
        },
      }),
      providers,
    }),
    /unknown provider instance missing-account/i,
    "An execution route must resolve to a configured provider account",
  )

  assert.throws(
    () => resolveExecutionSymbolsByProvider({
      appConfig: createAppConfig({
        executionRouting: {
          routes: [
            { ...createRoutes()[0],
  providerInstanceId: "binance-live-secondary" },
            createRoutes()[1],
          ],
        },
      }),
      providers,
    }),
    /configured for testnet/i,
    "A TESTNET market must not execute through a LIVE provider instance",
  )
})

test("rejects routes for disabled or unconfigured markets and unknown strategy IDs", () => {
  const invalidRoutes = [
    { ...createRoutes()[0],
  symbol: "UNKNOWNUSDT" },
    { ...createRoutes()[0],
  symbol: "SOLUSDT" },
    { ...createRoutes()[0],
  strategyId: "UNSUPPORTED_STRATEGY",
  symbol: "BTCUSDT" },
  ]

  for (const route of invalidRoutes) {
    assert.throws(
      () => resolveExecutionSymbolsByProvider({
        appConfig: createAppConfig({
          executionRouting: { routes: [route, createRoutes()[1]] },
        }),
        providers,
      }),
      /unconfigured symbol|disabled market|unsupported strategy/i,
      "Execution routing must not enable an unconfigured market or deferred Recovery Seller strategy",
    )
  }
})

test("rejects malformed route tables and duplicate provider identities", () => {
  assert.throws(
    () => resolveExecutionSymbolsByProvider({
      appConfig: createAppConfig({
        executionRouting: {
          routes: [
            { ...createRoutes()[0],
  fallbackProviderInstanceId: "binance-live-secondary" },
            createRoutes()[1],
          ],
        },
      }),
      providers,
    }),
    /must contain only strategyId, symbol, and providerInstanceId/i,
    "Execution route records must not introduce implicit fallback fields",
  )

  assert.throws(
    () => resolveExecutionSymbolsByProvider({
      appConfig: createAppConfig({
        executionRouting: { routes: createRoutes() },
      }),
      providers: [providers[0], { ...providers[0] }],
    }),
    /unique configured provider instance IDs/i,
    "Provider identity must be unambiguous before route resolution",
  )
})


test("returns a mutation-protected execution route map", () => {
  const result = resolveExecutionSymbolsByProvider({
    appConfig: createAppConfig({
      executionRouting: { routes: createRoutes() },
    }),
    providers,
  })
  assert.throws(() => result.set("binance-testnet-primary", ["ETHUSDT"]), /ReadonlyMap/)
  assert.throws(() => result.delete("binance-testnet-primary"), /ReadonlyMap/)
})

test("rejects configured provider instances with no execution markets", () => {
  assert.throws(
    () => resolveExecutionSymbolsByProvider({
      appConfig: createAppConfig({
        executionRouting: { routes: createRoutes() },
      }),
      providers: [...providers, {
        providerInstanceId: "binance-unused",
        providerType: PROVIDER_TYPES.BINANCE,
        environment: TRADING_ENVIRONMENTS.TESTNET,
      }],
    }),
    /no execution routes; data-only provider instances are not supported/,
  )
})


function createExpectedSameMarketCgAndRsRoutes() {
  return [
    ["binance-testnet-primary", [
      {
        strategyId: StrategyId.COIN_GRABBER,
        symbol: "BTCUSDT",
      },
      {
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
        symbol: "BTCUSDT",
      },
      {
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
        symbol: "DOGEUSDT",
      },
    ]],
    ["binance-live-secondary", [
      {
        strategyId: StrategyId.COIN_GRABBER,
        symbol: "ETHUSDT",
      },
    ]],
  ]
}

function createSameMarketCgAndRsRouteFixture() {
  const legacyPositionReducerPairs = {
    BTCUSDT: {
      enabled: true,
      tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
    },
    DOGEUSDT: {
      enabled: true,
      tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
    },
  }
  const routes = [
    ...createRoutes(),
    {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      symbol: "BTCUSDT",
      providerInstanceId: "binance-testnet-primary",
    },
    {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      symbol: "DOGEUSDT",
      providerInstanceId: "binance-testnet-primary",
    },
  ]
  return {
    appConfig: createAppConfig({
      strategies: {
        CG_coinGrabber: {
          pairs,
        },
        "legacy-position-reducer": {
          enabled: true,
          pairs: legacyPositionReducerPairs,
        },
      },
      executionRouting: {
        routes,
      },
    }),
    expectedRoutes: createExpectedSameMarketCgAndRsRoutes(),
  }
}

test("preserves strategy identity for same-market CG and LPR routes on one provider", () => {
  const fixture = createSameMarketCgAndRsRouteFixture()
  const result = resolveExecutionRoutesByProvider({
    appConfig: fixture.appConfig,
    providers,
  })

  assert.deepEqual(
    [...result],
    fixture.expectedRoutes,
    "The account runtime must retain strategy identity even when its market-data/execution symbol list is deduplicated",
  )
})


test("routes default LINEAUSDT Recovery Seller only to the TESTNET provider", () => {
  const configuredApp = structuredClone(appConfig)
  configuredApp.strategies.CG_coinGrabber.pairs = {
    ETHUSDT: {
      enabled: true,
      tradingEnvironment: TRADING_ENVIRONMENTS.LIVE,
    },
  }

  const testnetRoutes = resolveExecutionRoutesByProvider({
    appConfig: configuredApp,
    providers: [providers[0]],
  })
  assert.deepEqual(
    [...testnetRoutes.get("binance-testnet-primary")].filter(({ strategyId }) =>
      strategyId === StrategyId.LEGACY_POSITION_REDUCER),
    [
      {
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
        symbol: "LINEAUSDT",
      },
      {
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
        symbol: "ARBUSDT",
      },
      {
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
        symbol: "ADAUSDT",
      },
    ],
    "TESTNET must select all enabled TESTNET LPR markets from the default app configuration.",
  )

  const liveRoutes = resolveExecutionRoutesByProvider({
    appConfig: configuredApp,
    providers: [providers[1]],
  })
  assert.deepEqual(
    [...liveRoutes.get("binance-live-secondary")].filter(({ strategyId }) =>
      strategyId === StrategyId.LEGACY_POSITION_REDUCER),
    [],
    "LIVE must never select the TESTNET-only LINEAUSDT RS market.",
  )
})


test("normalizes a historical Recovery Seller route to canonical LPR provider identity", () => {
  const result = resolveExecutionRoutesByProvider({
    appConfig: {
      strategies: {
        "legacy-position-reducer": {
          enabled: true,
          pairs: {
            LINEAUSDT: {
              enabled: true,
              tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
            },
          },
        },
      },
      executionRouting: {
        routes: [{
          strategyId: "RS_recoverySeller",
          symbol: "LINEAUSDT",
          providerInstanceId: "binance-testnet-primary",
        }],
      },
    },
    providers: [providers[0]],
  })

  assert.deepEqual([...result], [[
    "binance-testnet-primary",
    [{
      strategyId: "legacy-position-reducer",
      symbol: "LINEAUSDT",
    }],
  ]], "Historical strategy IDs must normalize before provider routing and must never be written back.")
})


test("rejects missing provider collections before resolving execution routes", () => {
  for (const configuredProviders of [undefined, []]) {
    assert.throws(
      () => resolveExecutionRoutesByProvider({
        appConfig: createAppConfig(),
        providers: configuredProviders,
      }),
      (error) => error.code === EXECUTION_ROUTING_ERROR_CODES.PROVIDERS_REQUIRED,
      "Execution routing must reject absent and empty provider collections before inspecting markets",
    )
  }
})

test("rejects provider instances with invalid identifiers, provider types, or environments", () => {
  const invalidProviders = [
    {
      ...providers[0],
      providerInstanceId: " ",
    },
    {
      ...providers[0],
      providerType: "",
    },
    {
      ...providers[0],
      providerType: undefined,
    },
    {
      ...providers[0],
      environment: TRADING_ENVIRONMENTS.BOTH,
    },
  ]

  for (const invalidProvider of invalidProviders) {
    assert.throws(
      () => resolveExecutionRoutesByProvider({
        appConfig: createAppConfig(),
        providers: [invalidProvider],
      }),
      (error) => error.code === EXECUTION_ROUTING_ERROR_CODES.PROVIDER_IDENTITIES_INVALID,
      "Provider identity validation must reject blank identifiers, missing provider types, and non-concrete environments",
    )
  }
})

test("rejects an enabled strategy with a malformed pair map", () => {
  assert.throws(
    () => resolveExecutionRoutesByProvider({
      appConfig: createAppConfig({
        strategies: {
          CG_coinGrabber: {
            pairs: null,
          },
        },
      }),
      providers: [providers[0]],
    }),
    (error) => error.code === EXECUTION_ROUTING_ERROR_CODES.STRATEGY_PAIR_MAP_INVALID,
    "An enabled strategy must expose an object pair map before routing can proceed",
  )
})

test("rejects malformed execution-routing containers", () => {
  for (const executionRouting of [
    null,
    [],
    { routes: {} },
    {
      unexpected: true,
      routes: [],
    },
  ]) {
    assert.throws(
      () => resolveExecutionRoutesByProvider({
        appConfig: createAppConfig({ executionRouting }),
        providers,
      }),
      (error) => error.code === EXECUTION_ROUTING_ERROR_CODES.CONFIG_INVALID,
      "Execution routing must reject null, array, non-array routes, and unknown configuration fields",
    )
  }
})


test("preserves legacy single-provider routing for markets without an optional broker selector", () => {
  const selectedConfig = createAppConfig({
    strategies: {
      CG_coinGrabber: {
        pairs: {
          BTCUSDT: {
            enabled: true,
            tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
            broker: BROKER_IDS.BINANCE,
          },
          ETHUSDT: {
            enabled: true,
            tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
          },
        },
      },
    },
  })

  const result = resolveExecutionRoutesByProvider({
    appConfig: selectedConfig,
    providers: [providers[0]],
  })

  assert.deepEqual(
    [...result.get("binance-testnet-primary")].map(({ symbol }) => symbol),
    ["BTCUSDT", "ETHUSDT"],
    "Adding an optional broker selector to one market must not require selectors on other legacy single-provider markets",
  )
})


test("allows an enabled legacy CG strategy with no pair map when LPR owns the single-provider route", () => {
  const result = resolveExecutionRoutesByProvider({
    appConfig: {
      strategies: {
        CG_coinGrabber: { enabled: true },
        "legacy-position-reducer": {
          enabled: true,
          pairs: {
            LINEAUSDT: {
              enabled: true,
              tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
            },
          },
        },
      },
    },
    providers: [providers[0]],
  })

  assert.deepEqual([...result], [[
    "binance-testnet-primary",
    [{
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      symbol: "LINEAUSDT",
    }],
  ]], "A missing legacy CG pair map must not prevent the enabled LPR market from using the single configured provider")
})

test("skips disabled markets while resolving selected single-provider routes", () => {
  const result = resolveExecutionRoutesByProvider({
    appConfig: createAppConfig({
      strategies: {
        CG_coinGrabber: {
          pairs: {
            BTCUSDT: {
              enabled: true,
              tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
              broker: BROKER_IDS.BINANCE,
            },
            SOLUSDT: {
              enabled: false,
              tradingEnvironment: TRADING_ENVIRONMENTS.BOTH,
            },
          },
        },
      },
    }),
    providers: [providers[0]],
  })

  assert.deepEqual([...result], [[
    "binance-testnet-primary",
    [{
      strategyId: StrategyId.COIN_GRABBER,
      symbol: "BTCUSDT",
    }],
  ]], "Disabled strategy markets must never receive execution routes or require broker selection")
})

test("keeps unselected markets out of a single provider's incompatible environment", () => {
  const result = resolveExecutionRoutesByProvider({
    appConfig: createAppConfig({
      strategies: {
        CG_coinGrabber: {
          pairs: {
            BTCUSDT: {
              enabled: true,
              tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
              broker: BROKER_IDS.BINANCE,
            },
            ETHUSDT: {
              enabled: true,
              tradingEnvironment: TRADING_ENVIRONMENTS.LIVE,
            },
          },
        },
      },
    }),
    providers: [providers[0]],
  })

  assert.deepEqual([...result], [[
    "binance-testnet-primary",
    [{
      strategyId: StrategyId.COIN_GRABBER,
      symbol: "BTCUSDT",
    }],
  ]], "A market without an explicit selector must retain environment-filtered legacy routing")
})

test("fails with a typed routing error when no provider matches a selected broker", () => {
  assert.throws(
    () => resolveExecutionRoutesByProvider({
      appConfig: createAppConfig({
        strategies: {
          CG_coinGrabber: {
            pairs: {
              BTCUSDT: {
                enabled: true,
                tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
                broker: "bitunix",
              },
            },
          },
        },
      }),
      providers: [
        providers[0],
        {
          providerInstanceId: "other-testnet-primary",
          providerType: "other",
          environment: TRADING_ENVIRONMENTS.TESTNET,
        },
      ],
    }),
    (error) => {
      assert.ok(error instanceof ExecutionRoutingError, "A missing provider match must retain the routing error type")
      assert.equal(error.code, EXECUTION_ROUTING_ERROR_CODES.BROKER_PROVIDER_NOT_FOUND, "A missing broker account must expose its stable routing code")
      assert.deepEqual(error.context, {
        strategyId: StrategyId.COIN_GRABBER,
        symbol: "BTCUSDT",
        selectedBroker: "bitunix",
        marketEnvironment: TRADING_ENVIRONMENTS.TESTNET,
      }, "The routing error must identify the selected broker and market environment")
      return true
    },
  )
})


test("skips disabled markets during multi-provider broker assignment", () => {
  const result = resolveExecutionRoutesByProvider({
    appConfig: createAppConfig({
      strategies: {
        CG_coinGrabber: {
          pairs: {
            BTCUSDT: {
              enabled: true,
              tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
              broker: BROKER_IDS.BINANCE,
            },
            ETHUSDT: {
              enabled: true,
              tradingEnvironment: TRADING_ENVIRONMENTS.LIVE,
              broker: BROKER_IDS.BINANCE,
            },
            SOLUSDT: {
              enabled: false,
              tradingEnvironment: TRADING_ENVIRONMENTS.BOTH,
            },
          },
        },
      },
    }),
    providers,
  })

  assert.deepEqual([...result], [
    ["binance-testnet-primary", [{
      strategyId: StrategyId.COIN_GRABBER,
      symbol: "BTCUSDT",
    }]],
    ["binance-live-secondary", [{
      strategyId: StrategyId.COIN_GRABBER,
      symbol: "ETHUSDT",
    }]],
  ], "Multi-provider routing must skip disabled pairs and assign every enabled market to its matching Binance account")
})

test("removes environment-disabled explicit strategy routes before provider-account routing", () => {
  const configured = applyHarvesterComponentEnvironmentOverrides({
    config: createAppConfig({
      strategies: {
        [StrategyId.COIN_GRABBER]: {
          pairs: {
            BTCUSDT: {
              enabled: true,
              tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
            },
          },
        },
        [StrategyId.LEGACY_POSITION_REDUCER]: {
          enabled: true,
          pairs: {
            LINEAUSDT: {
              enabled: true,
              tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
            },
          },
        },
        [StrategyId.GRID]: {
          enabled: true,
          pairs: {
            HYPEUSDT: {
              enabled: true,
              tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
            },
          },
        },
      },
      executionRouting: {
        routes: [
          {
            strategyId: StrategyId.COIN_GRABBER,
            symbol: "BTCUSDT",
            providerInstanceId: "binance-testnet-primary",
          },
          {
            strategyId: StrategyId.LEGACY_POSITION_REDUCER,
            symbol: "LINEAUSDT",
            providerInstanceId: "binance-testnet-primary",
          },
          {
            strategyId: StrategyId.GRID,
            symbol: "HYPEUSDT",
            providerInstanceId: "binance-testnet-primary",
          },
        ],
      },
    }),
    env: {
      HARVESTER_LPR_ENABLED: "false",
      HARVESTER_GRID_ENABLED: "false",
    },
  })

  const result = resolveExecutionRoutesByProvider({
    appConfig: configured,
    providers: [providers[0]],
  })

  assert.deepEqual([...result], [[
    "binance-testnet-primary",
    [{
      strategyId: StrategyId.COIN_GRABBER,
      symbol: "BTCUSDT",
    }],
  ]])
})
