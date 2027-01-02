import assert from "node:assert/strict"
import test from "node:test"

import {
  createMultiAccountAdapter,
  createStatus,
  createWorkspaceSnapshot,
  getMergeState,
} from "./create-binance-spot-merge-console-runtime.js"

const identity = {
  providerInstanceId: "binance-primary",
  accountId: "primary",
  environment: "testnet",
}

function createWorkspaceInput(overrides = {}) {
  return {
    brokerPort: {
      getExchangeMarkets: async () => ({
        ok: true,
        data: [{ symbol: "BTCUSDT" }],
      }),
      isUserDataReady: () => true,
      isMutationReady: () => true,
    },
    workspaceMerger: {
      listMergeableOrders: async () => ({
        ok: true,
        data: [{ brokerOrderId: "101" }],
      }),
    },
    identity,
    allowOrderMutations: true,
    mergeState: {
      inProgress: false,
      outcomeUnknown: false,
      unknownSymbol: null,
      unknownSourceOrderIds: [],
    },
    symbol: "BTCUSDT",
    ...overrides,
  }
}

function createAccountAdapter({ scope, available = true, listResult } = {}) {
  return {
    available,
    getStatus: () => scope,
    listMergeableOrders: async input => listResult ?? ({
      ok: true,
      data: [{
        accountId: scope.accountId,
        symbol: input?.symbol,
      }],
    }),
    previewMergeOrders: async () => ({
      ok: true,
      data: {
        accountId: scope.accountId,
        operation: "preview",
      },
    }),
    mergeOrders: async () => ({
      ok: true,
      data: {
        accountId: scope.accountId,
        operation: "merge",
      },
    }),
    close: async () => undefined,
  }
}

test("reuses per-runtime merge state and exposes mutation status", () => {
  const runtime = {}
  const mergeState = getMergeState(runtime)
  assert.equal(getMergeState(runtime), mergeState)

  const ready = createStatus({
    brokerPort: {
      isUserDataReady: () => true,
      isMutationReady: () => true,
    },
    identity,
    allowOrderMutations: true,
    mergeState,
  })
  assert.equal(ready.userDataReady, true)
  assert.equal(ready.orderMutationState, "READY")

  mergeState.inProgress = true
  assert.equal(createStatus({
    brokerPort: {
      isUserDataReady: () => true,
      isMutationReady: () => true,
    },
    identity,
    allowOrderMutations: true,
    mergeState,
  }).orderMutationState, "IN_PROGRESS")

  mergeState.outcomeUnknown = true
  assert.equal(createStatus({
    brokerPort: {
      isUserDataReady: () => true,
      isMutationReady: () => true,
    },
    identity,
    allowOrderMutations: true,
    mergeState,
  }).orderMutationState, "RECONCILIATION_REQUIRED")
})

test("falls back to mutation readiness and fails closed when capability checks throw", () => {
  const fallback = createStatus({
    brokerPort: {
      isMutationReady: () => true,
    },
    identity,
    allowOrderMutations: false,
    mergeState: getMergeState({}),
  })
  assert.equal(fallback.userDataReady, true)
  assert.equal(fallback.orderMutationState, "BLOCKED")

  const unavailable = createStatus({
    brokerPort: {
      isUserDataReady: () => {
        throw new Error("private session unavailable")
      },
      isMutationReady: () => {
        throw new Error("mutation gate unavailable")
      },
    },
    identity,
    allowOrderMutations: true,
    mergeState: getMergeState({}),
  })
  assert.equal(unavailable.userDataReady, false)
  assert.equal(unavailable.orderMutationState, "BLOCKED")
})

test("builds a workspace with verified markets and mergeable orders, including an empty-symbol view", async () => {
  let orderReads = 0
  const input = createWorkspaceInput({
    workspaceMerger: {
      listMergeableOrders: async ({ symbol }) => {
        orderReads += 1
        assert.equal(symbol, "BTCUSDT")
        return {
          ok: true,
          data: [{ brokerOrderId: "101" }],
        }
      },
    },
  })

  const result = await createWorkspaceSnapshot(input)
  assert.equal(result.ok, true)
  assert.equal(result.data.data.markets.data[0].symbol, "BTCUSDT")
  assert.equal(result.data.data.mergeableOrders.data[0].brokerOrderId, "101")
  assert.equal(orderReads, 1)

  const empty = await createWorkspaceSnapshot({
    ...input,
    symbol: undefined,
  })
  assert.equal(empty.ok, true)
  assert.deepEqual(empty.data.data.mergeableOrders.data, [])
  assert.equal(orderReads, 1)

  const notReady = await createWorkspaceSnapshot({
    ...input,
    brokerPort: {
      getExchangeMarkets: async () => ({
        ok: true,
        data: [{ symbol: "BTCUSDT" }],
      }),
      isUserDataReady: () => false,
      isMutationReady: () => false,
    },
  })
  assert.equal(notReady.data.userDataReady, false)
  assert.equal(notReady.data.userDataStatus.state, "not_ready")
  assert.equal(notReady.data.orderMutationState, "BLOCKED")
})

test("fails closed when the market catalog throws or cannot be verified", async () => {
  const thrown = await createWorkspaceSnapshot(createWorkspaceInput({
    brokerPort: {
      getExchangeMarkets: async () => {
        throw new Error("market endpoint unavailable")
      },
      isUserDataReady: () => false,
      isMutationReady: () => false,
    },
  }))
  assert.equal(thrown.ok, false)
  assert.equal(thrown.error.code, "BINANCE_SPOT_MERGE_MARKET_CATALOG_UNAVAILABLE")

  const explicit = await createWorkspaceSnapshot(createWorkspaceInput({
    brokerPort: {
      getExchangeMarkets: async () => ({
        ok: false,
        errors: [{
          code: "MARKET_CATALOG_REJECTED",
          message: "catalog rejected",
        }],
      }),
    },
  }))
  assert.equal(explicit.ok, false)
  assert.equal(explicit.error.code, "MARKET_CATALOG_REJECTED")

  const unstructured = await createWorkspaceSnapshot(createWorkspaceInput({
    brokerPort: {
      getExchangeMarkets: async () => ({ ok: false }),
    },
  }))
  assert.equal(unstructured.ok, false)
  assert.equal(unstructured.error.code, "BINANCE_SPOT_MERGE_MARKET_CATALOG_UNAVAILABLE")
})

test("fails closed when mergeable-order reads return structured or unstructured failures", async () => {
  const explicit = await createWorkspaceSnapshot(createWorkspaceInput({
    workspaceMerger: {
      listMergeableOrders: async () => ({
        ok: false,
        errors: [{
          code: "ORDER_READ_REJECTED",
          message: "order read rejected",
        }],
      }),
    },
  }))
  assert.equal(explicit.ok, false)
  assert.equal(explicit.error.code, "ORDER_READ_REJECTED")

  const unstructured = await createWorkspaceSnapshot(createWorkspaceInput({
    workspaceMerger: {
      listMergeableOrders: async () => ({ ok: false }),
    },
  }))
  assert.equal(unstructured.ok, false)
  assert.equal(unstructured.error.code, "BINANCE_SPOT_MERGE_ORDERS_UNAVAILABLE")
})

test("routes one available Binance account directly and ignores non-Binance or incomplete runtimes", () => {
  const accountRuntime = {
    providerType: "binance",
    getTradingConsoleMergePort: () => ({}),
    scope: identity,
  }
  const adapter = createAccountAdapter({ scope: identity })
  let creations = 0
  const result = createMultiAccountAdapter({
    runtime: {
      accountRuntimes: [
        accountRuntime,
        {
          providerType: "bitunix",
          getTradingConsoleMergePort: () => ({}),
        },
        { providerType: "binance" },
      ],
    },
    env: {},
    logger: undefined,
    createAdapter: () => {
      creations += 1
      return adapter
    },
    accountScopeFailure: () => ({ ok: false }),
  })
  assert.equal(result, adapter)
  assert.equal(creations, 1)
})

function createAggregateAccountFixture() {
  let closed = 0
  const firstScope = { ...identity }
  const secondScope = {
    providerInstanceId: "binance-secondary",
    accountId: "secondary",
    environment: "live",
  }
  const first = createAccountAdapter({ scope: firstScope })
  const second = createAccountAdapter({ scope: secondScope })
  first.close = async () => {
    closed += 1
  }
  second.close = async () => {
    closed += 1
  }
  const aggregate = createMultiAccountAdapter({
    runtime: {
      accountRuntimes: [
        {
          providerType: "binance",
          getTradingConsoleMergePort() {},
          scope: firstScope,
        },
        {
          providerType: "binance",
          getTradingConsoleMergePort() {},
          scope: secondScope,
        },
      ],
    },
    env: {},
    logger: undefined,
    createAdapter: ({ runtime }) => runtime.scope === firstScope ? first : second,
    accountScopeFailure: () => ({
      ok: false,
      error: {
        code: "ACCOUNT_SCOPE_MISMATCH",
      },
    }),
  })
  return {
    aggregate,
    firstScope,
    secondScope,
    getClosed: () => closed,
  }
}

test("aggregates multiple account statuses, lists, scopes preview and merge, and closes adapters", async () => {
  const { aggregate, firstScope, secondScope, getClosed } = createAggregateAccountFixture()

  assert.equal(aggregate.available, true)
  assert.deepEqual(aggregate.getStatus().accounts, [firstScope, secondScope])
  assert.equal((await aggregate.getWorkspace()).error.code, "BINANCE_SPOT_ACCOUNT_SELECTION_REQUIRED")
  const listed = await aggregate.listMergeableOrders({ symbol: "BTCUSDT" })
  assert.equal(listed.ok, true)
  assert.deepEqual(listed.data.map(item => item.accountId), ["primary", "secondary"])

  const preview = await aggregate.previewMergeOrders({
    providerInstanceId: secondScope.providerInstanceId,
    accountId: secondScope.accountId,
    environment: secondScope.environment,
  })
  assert.equal(preview.data.accountId, "secondary")
  const merged = await aggregate.mergeOrders({
    providerInstanceId: firstScope.providerInstanceId,
    accountId: firstScope.accountId,
    environment: firstScope.environment,
  })
  assert.equal(merged.data.accountId, "primary")
  const mismatch = await aggregate.previewMergeOrders({
    providerInstanceId: "unknown",
    accountId: "unknown",
    environment: "live",
  })
  assert.equal(mismatch.error.code, "ACCOUNT_SCOPE_MISMATCH")

  await aggregate.close()
  assert.equal(getClosed(), 2)
})

test("returns a failed account-wide order read", async () => {
  const firstScope = { ...identity }
  const secondScope = {
    providerInstanceId: "binance-secondary",
    accountId: "secondary",
    environment: "live",
  }
  const failed = createAccountAdapter({
    scope: secondScope,
    listResult: {
      ok: false,
      error: {
        code: "ORDER_READ_FAILED",
      },
    },
  })
  const aggregate = createMultiAccountAdapter({
    runtime: {
      accountRuntimes: [
        {
          providerType: "binance",
          getTradingConsoleMergePort() {},
          scope: firstScope,
        },
        {
          providerType: "binance",
          getTradingConsoleMergePort() {},
          scope: secondScope,
        },
      ],
    },
    env: {},
    logger: undefined,
    createAdapter: ({ runtime }) => runtime.scope === firstScope
      ? createAccountAdapter({ scope: firstScope })
      : failed,
    accountScopeFailure: () => ({ ok: false }),
  })
  const result = await aggregate.listMergeableOrders({ symbol: "BTCUSDT" })
  assert.equal(result.error.code, "ORDER_READ_FAILED")
})

test("represents no available Binance accounts safely", async () => {
  const firstScope = { ...identity }
  const unavailable = createMultiAccountAdapter({
    runtime: {
      accountRuntimes: [
        {
          providerType: "binance",
          getTradingConsoleMergePort() {},
          scope: firstScope,
        },
      ],
    },
    env: {},
    logger: undefined,
    createAdapter: () => createAccountAdapter({
      scope: firstScope,
      available: false,
    }),
    accountScopeFailure: () => ({ ok: false }),
  })
  assert.equal(unavailable.available, false)
  assert.deepEqual(unavailable.getStatus().accounts, [])
  assert.equal((await unavailable.getWorkspace()).error.code, "BINANCE_SPOT_ACCOUNT_SELECTION_REQUIRED")
  assert.deepEqual((await unavailable.listMergeableOrders({ symbol: "BTCUSDT" })).data, [])
})
