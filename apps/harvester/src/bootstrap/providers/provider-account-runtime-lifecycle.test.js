import assert from "node:assert/strict"
import test from "node:test"
import { createMultiAccountRuntime } from "./provider-account-runtime-lifecycle.js"

function createStartedAccount({ providerInstanceId, calls, durableAcknowledged = true }) {
  return {
    provider: {
      providerInstanceId,
      providerType: "binance",
      accountId: `account-${providerInstanceId}`,
      environment: "testnet",
    },
    runtime: {
      account: { providerInstanceId },
      environment: "testnet",
      connected: true,
      tradingEnabled: true,
      userDataReady: true,
      subscriptions: [`${providerInstanceId}-subscription`],
      stop: async () => {
        calls.push(`stop-runtime:${providerInstanceId}`)
        return {
          ok: true,
          status: "STOPPED",
          data: {
            durableProcessStopAcknowledged: durableAcknowledged,
          },
        }
      },
      stopMarketData: async () => {
        calls.push(`stop-market-data:${providerInstanceId}`)
        return { ok: true }
      },
    },
    executionEnabled: true,
    runtimeStopped: false,
    marketDataStopped: false,
    durableProcessStopAcknowledged: false,
  }
}

test("multi-account runtime stops providers in reverse order and aggregates durable acknowledgement", async () => {
  const calls = []
  const startedAccounts = [
    createStartedAccount({
      providerInstanceId: "first",
      calls,
    }),
    createStartedAccount({
      providerInstanceId: "second",
      calls,
    }),
  ]
  const runtime = createMultiAccountRuntime({
    appConfig: {},
    startedAccounts,
    failedAccounts: [],
  })

  const result = await runtime.stop()

  assert.deepEqual(calls, [
    "stop-runtime:second",
    "stop-market-data:second",
    "stop-runtime:first",
    "stop-market-data:first",
  ], "Aggregate shutdown must stop provider runtimes in reverse startup order before their market-data intake.")
  assert.deepEqual(result, {
    ok: true,
    status: "STOPPED",
    stopped: true,
    data: {
          durableProcessStopAcknowledged: true,
        },
  }, "The aggregate runtime must report STOPPED only after every provider runtime and market-data stage succeeds.")
  assert.equal(runtime.userDataReady, true, "Aggregate user-data readiness must reflect all started provider runtimes.")
})

test("multi-account runtime withholds aggregate STOPPED when one provider stop is unconfirmed", async () => {
  const calls = []
  const startedAccounts = [
    createStartedAccount({
      providerInstanceId: "first",
      calls,
    }),
    createStartedAccount({
      providerInstanceId: "second",
      calls,
    }),
  ]
  startedAccounts[1].runtime.stop = async () => ({
    ok: true,
    status: "RUNNING",
  })
  const runtime = createMultiAccountRuntime({
    appConfig: {},
    startedAccounts,
    failedAccounts: [],
  })

  const result = await runtime.stop()

  assert.equal(result.ok, false, "An unconfirmed provider STOPPED state must fail aggregate shutdown.")
  assert.deepEqual(calls, [
    "stop-runtime:first",
    "stop-market-data:first",
  ], "A provider whose runtime stop is unconfirmed must not have its market-data intake stopped.")
  assert.equal(startedAccounts[0].runtimeStopped, true, "Successful provider shutdown progress must be retained for retry.")
})
