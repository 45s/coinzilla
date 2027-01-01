import test from 'node:test';
import assert from 'node:assert/strict';
import { NOTIFICATIONS_TG_PROFILES } from '../../../config/notifications-tg-profiles.js';
import { validateAppConfig } from '../../../src/infrastructure/config/app-config.js';
import { createHarvesterStrategyConfigValidators } from '../../../src/bootstrap/create-harvester-strategy-config-validators.js';
const strategyConfigValidators = createHarvesterStrategyConfigValidators();
const validateConfig = (config) => validateAppConfig({
  config,
  strategyConfigValidators,
});
function createPair({ minProfit = 0.1, makerRate = "0.001", takerRate = "0.001" } = {}) {
  return {
    enabled: true,
    tradingEnvironment: "both",
    enableVolatilityProtection: true,
    investmentLimit: "200",
    orderQuantity: "2",
    keepQuantity: 0.01,
    minProfit,
    priceStepPercent: 0.3,
    pricePrecision: 3,
    quantityPrecision: 2,
    fees: {
      makerRate,
      takerRate,
    },
  }
}

const validConfig = {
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
        LINKUSDT: createPair(),
        LINKFDUSD: createPair(),
        DOGEUSDT: createPair(),
        SOLFDUSD: createPair(),
        ZROUSDT: createPair({ minProfit: 0.01 }),
        ZROFDUSD: createPair({
          minProfit: 0.01,
          makerRate: "0",
        }),
      },
    },
  },
}
const strategy = (config) => config.strategies.CG_coinGrabber;

test('accepts nested CG_coinGrabber config and preserves mode toggles', () => {
  assert.equal(validateConfig(validConfig), validConfig);
  assert.equal(Object.hasOwn(validConfig, 'runtime'), false, 'exchange selection must not be stored in the application config module');
  assert.equal(strategy(validConfig).enabled, true);
  assert.equal(strategy(validConfig).settings.minProfit, undefined);
  assert.equal(strategy(validConfig).pairs.LINKUSDT.minProfit, 0.1);
  assert.equal(strategy(validConfig).pairs.ZROUSDT.minProfit, 0.01);
  assert.equal(strategy(validConfig).settings.conservative.enabled, true);
  assert.equal(strategy(validConfig).settings.aggressive.enabled, false);
  assert.ok(strategy(validConfig).pairs.ZROUSDT);
  assert.equal(strategy(validConfig).pairs.ZROUSDT.fees.makerRate, "0.001");
  assert.equal(strategy(validConfig).pairs.ZROUSDT.fees.takerRate, "0.001");
  assert.equal(strategy(validConfig).pairs.SOLFDUSD.fees.makerRate, "0.001");
  assert.equal(strategy(validConfig).pairs.SOLFDUSD.fees.takerRate, "0.001");
  assert.equal(strategy(validConfig).pairs.ZROFDUSD.fees.makerRate, "0");
  assert.equal(strategy(validConfig).pairs.ZROFDUSD.fees.takerRate, "0.001");
  assert.equal('settings' in validConfig, false);
  assert.equal('pairs' in validConfig, false);
});

test('requires at least 0.01 quote units of minimum profit on every pair', () => {
  for (const minProfit of [0, 0.009, -0.01, NaN, Infinity]) {
    const config = structuredClone(validConfig);
    strategy(config).pairs.LINKUSDT.minProfit = minProfit;
    assert.throws(() => validateConfig(config), /minProfit/);
  }
  const boundary = structuredClone(validConfig);
  strategy(boundary).pairs.LINKUSDT.minProfit = 0.01;
  assert.equal(validateConfig(boundary), boundary);
});

test('rejects the removed global minimum-profit setting', () => {
  const config = structuredClone(validConfig);
  strategy(config).settings.minProfit = 0.01;
  assert.throws(() => validateConfig(config), /settings.*minProfit.*configured on each market pair/);
});

test('rejects enabling the deferred Aggressive mode', () => {
  const config = structuredClone(validConfig);
  strategy(config).settings.aggressive.enabled = true;
  assert.throws(() => validateConfig(config), /settings.*aggressive.*enabled.*Aggressive strategy is deferred/);
});

test('allows the global Coin Grabber strategy to be disabled independently', () => {
  const strategyDisabled = structuredClone(validConfig);
  strategy(strategyDisabled).enabled = false;
  assert.equal(validateConfig(strategyDisabled), strategyDisabled,
    "A globally disabled strategy must not prevent another strategy from starting.");
  const conservativeDisabled = structuredClone(validConfig);
  strategy(conservativeDisabled).settings.conservative.enabled = false;
  assert.throws(() => validateConfig(conservativeDisabled), /settings.*conservative.*enabled.*Conservative must remain enabled/,
    "The currently composed Conservative mode must remain explicitly enabled while its parent strategy is active.");
});

test('rejects legacy flat settings/pairs and missing strategy-owned objects', () => {
  assert.throws(() => validateConfig({ settings: { minProfit: 0.01 },
pairs: {} }), /strategies.*expected an object/);
  const noSettings = structuredClone(validConfig); delete strategy(noSettings).settings;
  assert.throws(() => validateConfig(noSettings), /CG_coinGrabber.*settings.*expected an object/);
  const noPairs = structuredClone(validConfig); delete strategy(noPairs).pairs;
  assert.throws(() => validateConfig(noPairs), /CG_coinGrabber.*pairs.*expected an object/);
});

test('rejects priceStepPercent values that make the calculated BUY price invalid', () => {
  for (const priceStepPercent of [100, 100.01, 150]) {
    const config = structuredClone(validConfig);
    strategy(config).pairs.DOGEUSDT.priceStepPercent = priceStepPercent;
    assert.throws(() => validateConfig(config), /priceStepPercent.*less than 100/);
  }
  const boundary = structuredClone(validConfig);
  strategy(boundary).pairs.DOGEUSDT.priceStepPercent = 99.999;
  assert.equal(validateConfig(boundary), boundary);
});

test('rejects empty pairs', () => {
  const config = structuredClone(validConfig); strategy(config).pairs = {};
  assert.throws(() => validateConfig(config), /CG_coinGrabber.*pairs.*at least one pair/);
});

test('rejects invalid pair enabled flags, amounts, fees, and precision', () => {
  const invalidEnabled = structuredClone(validConfig); strategy(invalidEnabled).pairs.DOGEUSDT.enabled = 'true';
  assert.throws(() => validateConfig(invalidEnabled), /pairs.*DOGEUSDT.*enabled.*expected a boolean/);
  const invalidInvestment = structuredClone(validConfig); strategy(invalidInvestment).pairs.DOGEUSDT.investmentLimit = "0";
  assert.throws(() => validateConfig(invalidInvestment), /investmentLimit.*greater than zero/);
  const invalidOrderQuantity = structuredClone(validConfig); strategy(invalidOrderQuantity).pairs.DOGEUSDT.orderQuantity = "0";
  assert.throws(() => validateConfig(invalidOrderQuantity), /orderQuantity.*greater than zero/);
  const negativeFee = structuredClone(validConfig); strategy(negativeFee).pairs.DOGEUSDT.fees.makerRate = "-0.01";
  assert.throws(() => validateConfig(negativeFee), /makerRate/);
  const makerFeeAtUpperBound = structuredClone(validConfig); strategy(makerFeeAtUpperBound).pairs.DOGEUSDT.fees.makerRate = "1";
  assert.throws(() => validateConfig(makerFeeAtUpperBound), /fractional fee rate/);
  const takerFeeAtUpperBound = structuredClone(validConfig); strategy(takerFeeAtUpperBound).pairs.DOGEUSDT.fees.takerRate = "1";
  assert.throws(() => validateConfig(takerFeeAtUpperBound), /fractional fee rate/);
  const highestValidFees = structuredClone(validConfig);
  strategy(highestValidFees).pairs.DOGEUSDT.fees.makerRate = "0.999999";
  strategy(highestValidFees).pairs.DOGEUSDT.fees.takerRate = "0.999999";
  assert.equal(validateConfig(highestValidFees), highestValidFees);
  const invalidPrecision = structuredClone(validConfig); strategy(invalidPrecision).pairs.DOGEUSDT.pricePrecision = 1.5;
  assert.throws(() => validateConfig(invalidPrecision), /pricePrecision/);
});


test("the default app config includes the trader Telegram profile without credentials", () => {
  assert.equal(
    validConfig.notifications.telegram.enabled,
    true,
    "Telegram policy must be enabled in the single config while transport credentials remain external.",
  )
  assert.equal(
    validConfig.notifications.telegram.profile,
    NOTIFICATIONS_TG_PROFILES.TRADER,
    "The default Telegram profile must use the named trader profile constant without verbose event noise.",
  )
  assert.deepEqual(
    validConfig.notifications.telegram.markets,
    [],
    "An empty Telegram market list must mean all configured markets rather than silently suppressing alerts.",
  )
  assert.deepEqual(
    validConfig.notifications.telegram.events,
    {},
    "The default profile must not require custom overrides.",
  )
})

test("accepts different enabled-market selections without freezing deployment-specific symbols", () => {
  const config = structuredClone(validConfig);
  const pairs = Object.values(strategy(config).pairs);

  for (const pairConfig of pairs) {
    pairConfig.enabled = false;
  }
  pairs[0].enabled = true;
  assert.equal(
    validateConfig(config),
    config,
    "A valid configuration with one selected market must not depend on a hard-coded market name.",
  );

  pairs[0].enabled = false;
  pairs[1].enabled = true;
  assert.equal(
    validateConfig(config),
    config,
    "Changing the selected market must remain a configuration edit, not require rewriting a unit-test snapshot.",
  );
});

test("keeps named Telegram notification profile identifiers immutable", () => {
  assert.ok(
    Object.isFrozen(NOTIFICATIONS_TG_PROFILES),
    "Notification profile identifiers must be exposed as an immutable named constant object.",
  );
});


test("allows globally disabled Aggressive Coin Grabber presets without activating the deferred runtime", () => {
  const config = structuredClone(validConfig);
  strategy(config).enabled = false;
  config.strategies["GC-aggressive"] = {
    enabled: false,
    pairs: {
      FUTUREUSDT: {
        enabled: true,
      },
    },
  };
  assert.equal(validateConfig(config), config,
    "An inactive Aggressive strategy preset must not block independently enabled strategies.");
});
