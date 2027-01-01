import { defineScenario } from "../../../shared/define-scenario.js"

const DSR_INPUT_SCHEMA = Object.freeze({
  type: "object",
  required: [],
  properties: Object.freeze({}),
  additionalProperties: false,
})

const testFile = "apps/harvester/test/scenarios/legacy-position-reducer/shared-market-volatility/configuration-conflict/execution.test.js"
const testTitle = "RS-008-017 executes shared-market volatility configuration through HSR"

export const legacyPositionReducerSharedMarketVolatilityScenario = defineScenario({
  id: "RS-008-017",
  family: "RS-008",
  name: "same-market CG and LPR volatility protection settings must agree",
  priority: "P0",
  authority: [
    "apps/harvester/docs/strategies/conservative/volatility-protection.md",
    "apps/harvester/docs/strategies/lpr/legacy-position-reducer-scenario-testing.md#rs-008--cglpr-shared-account-resources-and-concurrency-p0",
    "issue-1780: RS-008-017-A LPR-only market shared volatility gate",
    "issue-1780: RS-008-017-B shared market volatility configuration",
    "issue-1780: RS-008-017-C disabled volatility protection",
    "issue-1780: RS-008-017-D recovery SELL volatility exception",
    "issue-1780: RS-008-017-E owned-BUY-only volatility cancellation",
  ],
  layer: "APPLICATION",
  configFields: ["RS_PAIR.enableVolatilityProtection"],
  covers: {
      rules: [
        "RS_SHARED_MARKET_VOLATILITY_CONFIGURATION_MUST_AGREE",
      ],
      decisions: [
        "RS_BUY_ELIGIBILITY",
        "RS_SELL_ELIGIBILITY",
      ],
      states: [
      ],
      transitions: [
      ],
      invariants: [
        "RS_STABLE_OWNERSHIP",
      ],
    },
  given: {
    input: {
      marketSymbol: "BTCUSDT",
      cgProtectionEnabled: true,
      lprProtectionEnabled: false,
    },
  },
  when: [{
    type: "resolve-shared-market-volatility-config",
    inputKey: "input",
  }],
  then: {
    configurationRejected: true,
    error: "Market BTCUSDT has conflicting volatility protection settings for CG and LPR",
  },
  mustNot: [
    "silently choose the CG or RS volatility setting for a shared enabled market",
    "start Harvester or connect a broker while validating this configuration",
    "submit, cancel or otherwise mutate any order",
  ],
  subcases: [
    {
      id: "RS-008-017-A",
      description: "an enabled LPR-only market without a CG execution route receives the shared market-owned volatility submission gate",
      status: "TEST-MAPPED",
      test: {
        file: "apps/harvester/test/scenarios/legacy-position-reducer/shared-market-volatility/rs-008-024-lpr-only-market-uses-shared-volatility-gate/execution.test.js",
        title: "RS-008-024 executes its shared-market volatility safety contract through HSR",
      },
      evidence: null,
    },
    {
      id: "RS-008-017-B",
      description: "same-market enabled CG and LPR routes with conflicting explicit volatility-protection booleans fail during configuration resolution",
      status: "TEST-MAPPED",
      test: {
        file: testFile,
        title: testTitle,
      },
      evidence: null,
    },
    {
      id: "RS-008-017-C",
      description: "disabled volatility protection skips volatility-specific reads and blocking, while an independent market pause still blocks the order",
      status: "TEST-MAPPED",
      test: {
        file: "apps/harvester/test/scenarios/legacy-position-reducer/shared-market-volatility/rs-008-025-disabled-volatility-skips-only-volatility-work/execution.test.js",
        title: "RS-008-025 executes its shared-market volatility safety contract through HSR",
      },
      evidence: null,
    },
    {
      id: "RS-008-017-D",
      description: "a recovery SELL bypasses active volatility protection only; an independent market pause still blocks it, while all other gates satisfied permit the SELL",
      status: "TEST-MAPPED",
      test: {
        file: "apps/harvester/test/scenarios/legacy-position-reducer/shared-market-volatility/rs-008-026-recovery-sell-bypasses-only-volatility-gate/execution.test.js",
        title: "RS-008-026 executes its shared-market volatility safety contract through HSR",
      },
      evidence: null,
    },
    {
      id: "RS-008-017-E",
      description: "market-owned volatility cancellation includes current-process CG and LPR BUY orders but excludes registered SELL orders and external/manual orders outside the OrderRegistry",
      status: "TEST-MAPPED",
      test: {
        file: "apps/harvester/test/scenarios/legacy-position-reducer/shared-market-volatility/rs-008-027-volatility-cancels-only-owned-active-buys/execution.test.js",
        title: "RS-008-027 executes its shared-market volatility safety contract through HSR",
      },
      evidence: null,
    },
  ],
  implementation: [
    "apps/harvester/src/bootstrap/config/resolve-harvester-options.js",
  ],
  test: {
    file: testFile,
    title: testTitle,
  },
  status: "TEST-MAPPED",
  evidence: null,
  inputSchema: DSR_INPUT_SCHEMA,
  input: Object.freeze({}),
  execution: { executorId: "recovery-seller.shared-market-volatility" },
  executable: true,
  executionStatus: "EXECUTABLE",
  readinessReasons: Object.freeze([]),
})

// Historical scenario export retained for existing HSR references.
