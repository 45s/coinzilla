import assert from "node:assert/strict"
import nodeTest from "node:test"
import { HARVESTER_EVENT_NAMES } from "../application/events/event-names.js"
import { logRuntimeStartedStatus, publishRuntimeStarted } from "./process-runtime-status.js"

nodeTest("publishes runtime status with the enabled market list and trading readiness", () => {
  const published = []
  const logged = []
  publishRuntimeStarted({
    runtime: {
      connected: true,
      brokerName: "binance",
      strategyMode: "conservative",
      tradingEnabled: true,
      subscriptions: ["ADAUSDT"],
      appConfig: {
        strategies: {
          CG_coinGrabber: {
            pairs: {
              ADAUSDT: {
                enabled: true,
              },
              DOGEUSDT: {
                enabled: false,
              },
            },
          },
        },
      },
    },
    runtimeConfig: {
      brokerName: "binance",
      tradingMode: "testnet",
    },
    eventPublisher: {
      publish: (event) => published.push(event),
    },
    logger: {
      system: (message) => logged.push(message),
    },
  })
  assert.equal(published[0].name, HARVESTER_EVENT_NAMES.STARTED, "The runtime-start event must use the canonical event name.")
  assert.deepEqual(published[0].data.enabledMarkets, ["ADAUSDT"], "Only configured enabled markets belong in runtime-start evidence.")
  assert.equal(published[0].data.tradingEnabled, true, "The event must preserve the actual trading readiness state.")
  assert.equal(published[0].data.tradingMode, "testnet", "The event must carry the effective exchange environment.")
  assert.equal(logged.length, 1, "Runtime status should be reported exactly once.")
})

nodeTest("reports disconnected runtime without claiming trading readiness", () => {
  const logged = []
  logRuntimeStartedStatus({
    runtime: {
      connected: false,
      tradingEnabled: false,
    },
    runtimeConfig: {
      brokerName: "binance",
      tradingMode: "testnet",
    },
    logger: {
      system: (message) => logged.push(message),
    },
  })
  assert.equal(logged.length, 1, "A disconnected runtime should produce one status log.")
  assert.match(logged[0], /not established/i, "The log must not imply a connected or trading-ready runtime.")
})


nodeTest("reports multiple provider accounts and uses subscribed markets for startup evidence", () => {
  const published = []
  const logged = []
  publishRuntimeStarted({
    runtime: {
      connected: true,
      brokerName: "binance",
      strategyMode: "conservative",
      tradingEnabled: false,
      providerAccounts: [{ id: "a" }, { id: "b" }],
      failedAccounts: [{ lockRetained: true }],
      subscriptions: ["DOGEUSDT", "ADAUSDT"],
      appConfig: {
        strategies: {
          CG_coinGrabber: {
            pairs: {
              DOGEUSDT: { enabled: true },
            },
          },
        },
      },
    },
    runtimeConfig: {
      brokerName: "binance",
      tradingMode: "live",
    },
    eventPublisher: {
      publish: (event) => published.push(event),
    },
    logger: {
      system: (message) => logged.push(message),
    },
  })

  assert.deepEqual(published[0].data.enabledMarkets, ["DOGEUSDT", "ADAUSDT"])
  assert.equal(published[0].data.tradingMode, "live")
  assert.match(logged[0], /2 independent provider account\(s\)/)
  assert.match(logged[0], /1 account\(s\) failed to start/)
  assert.match(logged[0], /1 account lock\(s\) retained/)
})

nodeTest("reports the explicit exchange mode for connected read-only runtime", () => {
  const logged = []
  logRuntimeStartedStatus({
    runtime: {
      connected: true,
      brokerName: "binance",
      strategyMode: "read-only",
      tradingEnabled: false,
      subscriptions: [],
    },
    runtimeConfig: {
      brokerName: "binance",
      tradingMode: "live",
    },
    logger: {
      system: (message) => logged.push(message),
    },
  })

  assert.equal(logged[0], "Connected; binance trading mode is LIVE.")
})
