import assert from "node:assert/strict"
import test from "node:test"

import { BitunixFuturesConfig } from "../config/bitunix-futures-config.js"
import { BitunixFuturesRestClient } from "./rest-client.js"

function createConfig({ apiKey = "bitunix-rate-limit-test-key", rateLimitScope } = {}) {
  return new BitunixFuturesConfig({
    apiKey,
    apiSecret: "bitunix-rate-limit-test-secret",
    tradingMode: "live",
    ...(rateLimitScope === undefined ? {} : { rateLimitScope }),
  })
}

test("Bitunix Futures REST client serializes concurrent requests at a conservative 10 requests per second", async () => {
  let clock = 0
  const calls = []
  const delays = []
  const client = new BitunixFuturesRestClient({
    config: createConfig(),
    now: () => 1_700_000_000_000,
    rateLimitNow: () => clock,
    sleepFn: async (delay) => {
      delays.push(delay)
      clock += delay
    },
    fetchFn: async (...args) => {
      const [url] = args
      calls.push({
        url: String(url),
        time: clock,
      })
      return {
        ok: true,
        status: 200,
        json: async () => ({
          code: 0,
          data: [],
        }),
      }
    },
  })

  await Promise.all([
    client.request({
      method: "GET",
      path: "/api/v1/futures/account",
      queryParams: {
        marginCoin: "USDT",
      },
    }),
    client.request({
      method: "GET",
      path: "/api/v1/futures/account",
      queryParams: {
        marginCoin: "USDT",
      },
    }),
    client.request({
      method: "GET",
      path: "/api/v1/futures/account",
      queryParams: {
        marginCoin: "USDT",
      },
    }),
  ])

  assert.deepEqual(calls.map(({ time }) => time), [0, 100, 200])
  assert.deepEqual(delays, [100, 100])
})


test("Bitunix Futures REST rate limiting is shared across clients using the same API key", async () => {
  let clock = 0
  const calls = []
  const firstConfig = createConfig({
    apiKey: "bitunix-rate-limit-shared-test-key",
  })
  const secondConfig = createConfig({
    apiKey: "bitunix-rate-limit-shared-test-key",
  })
  const dependencies = {
    now: () => 1_700_000_000_000,
    rateLimitNow: () => clock,
    sleepFn: async (delay) => {
      clock += delay
    },
    fetchFn: async (...args) => {
      calls.push(clock)
      const [url] = args
      return {
        ok: true,
        status: 200,
        json: async () => ({
          code: 0,
          data: String(url),
        }),
      }
    },
  }
  const firstClient = new BitunixFuturesRestClient({
    ...dependencies,
    config: firstConfig,
  })
  const secondClient = new BitunixFuturesRestClient({
    ...dependencies,
    config: secondConfig,
  })

  await Promise.all([
    firstClient.request({
      method: "GET",
      path: "/api/v1/futures/account",
    }),
    secondClient.request({
      method: "GET",
      path: "/api/v1/futures/account",
    }),
  ])

  assert.deepEqual(calls, [0, 100])
})


function createRateLimitTestClient({ apiKey, calls }) {
  let clock = 0
  const client = new BitunixFuturesRestClient({
    config: createConfig({
      apiKey,
    }),
    now: () => 1_700_000_000_000,
    rateLimitNow: () => clock,
    sleepFn: async (delay) => {
      clock += delay
    },
    fetchFn: async (url) => {
      calls.push({
        path: new URL(url).pathname,
        time: clock,
      })
      return {
        ok: true,
        status: 200,
        json: async () => ({
          code: 0,
          data: {},
        }),
      }
    },
  })
  return client
}

test("Bitunix Futures REST applies the documented slower limits to close-position endpoints", async () => {
  const calls = []
  const client = createRateLimitTestClient({
    apiKey: "bitunix-close-rate-limit-test-key",
    calls,
  })
  const requests = [
    {
      path: "/api/v1/futures/trade/close_all_position",
      body: {},
    },
    {
      path: "/api/v1/futures/trade/close_all_position",
      body: {},
    },
    {
      path: "/api/v1/futures/trade/flash_close_position",
      body: {
        positionId: "position-1",
      },
    },
    {
      path: "/api/v1/futures/trade/flash_close_position",
      body: {
        positionId: "position-2",
      },
    },
  ]

  for (const request of requests) {
    await client.request({
      method: "POST",
      ...request,
      stateChanging: true,
    })
  }

  assert.deepEqual(calls, [
    {
      path: "/api/v1/futures/trade/close_all_position",
      time: 0,
    },
    {
      path: "/api/v1/futures/trade/close_all_position",
      time: 1_000,
    },
    {
      path: "/api/v1/futures/trade/flash_close_position",
      time: 1_100,
    },
    {
      path: "/api/v1/futures/trade/flash_close_position",
      time: 1_300,
    },
  ], "close-all and flash-close requests must respect their documented per-UID rates while preserving the global queue")
})


test("Bitunix Futures REST shares one in-process schedule across API keys with the same explicit UID scope", async () => {
  let clock = 0
  const calls = []
  const dependencies = {
    rateLimitNow: () => clock,
    sleepFn: async (delay) => {
      clock += delay
    },
    fetchFn: async () => {
      calls.push(clock)
      return {
        ok: true,
        status: 200,
        json: async () => ({
          code: 0,
          data: {},
        }),
      }
    },
  }
  const firstClient = new BitunixFuturesRestClient({
    ...dependencies,
    config: createConfig({
      apiKey: "bitunix-uid-scope-key-a",
      rateLimitScope: "uid-scope-test-42",
    }),
  })
  const secondClient = new BitunixFuturesRestClient({
    ...dependencies,
    config: createConfig({
      apiKey: "bitunix-uid-scope-key-b",
      rateLimitScope: "uid-scope-test-42",
    }),
  })

  await Promise.all([
    firstClient.request({
      method: "GET",
      path: "/api/v1/futures/account",
    }),
    secondClient.request({
      method: "GET",
      path: "/api/v1/futures/account",
    }),
  ])

  assert.deepEqual(calls, [0, 100], "different API keys configured for one UID must consume one shared in-process rate-limit schedule")
})

test("Bitunix Futures REST waits for an injected atomic UID coordinator reservation before dispatch", async () => {
  let clock = 0
  const reservations = []
  const calls = []
  const client = new BitunixFuturesRestClient({
    config: createConfig({
      apiKey: "bitunix-distributed-scheduler-key",
      rateLimitScope: "uid-scope-distributed-test",
    }),
    rateLimitNow: () => clock,
    sleepFn: async (delay) => {
      clock += delay
    },
    rateLimitCoordinator: {
      async reserve(input) {
        reservations.push(input)
        return 250
      },
    },
    fetchFn: async () => {
      calls.push(clock)
      return {
        ok: true,
        status: 200,
        json: async () => ({
          code: 0,
          data: {},
        }),
      }
    },
  })

  await client.request({
    method: "POST",
    path: "/api/v1/futures/trade/close_all_position",
    body: {},
    stateChanging: true,
  })

  assert.deepEqual(reservations, [{
    scope: "uid-scope-distributed-test",
    path: "/api/v1/futures/trade/close_all_position",
    globalIntervalMs: 100,
    pathIntervalMs: 1_000,
  }], "the coordinator must atomically reserve the shared UID and endpoint-specific rate-limit slot")
  assert.deepEqual(calls, [250], "REST dispatch must wait for the delay returned by the coordinator")
})

test("Bitunix Futures REST rejects malformed distributed rate-limit coordinators before network I/O", async () => {
  let requestCount = 0
  assert.throws(() => new BitunixFuturesRestClient({
    config: createConfig({
      apiKey: "bitunix-invalid-coordinator-key",
      rateLimitScope: "uid-scope-invalid-coordinator",
    }),
    rateLimitCoordinator: {
      reserve: true,
    },
    fetchFn: async () => {
      requestCount += 1
    },
  }), /rateLimitCoordinator.*reserve/i, "a coordinator without a callable atomic reserve operation must be rejected during client construction")

  assert.equal(requestCount, 0, "invalid coordinator configuration must fail before any REST dispatch")
})


test("Bitunix Futures REST requires an explicit UID scope when a distributed coordinator is injected", () => {
  assert.throws(() => new BitunixFuturesRestClient({
    config: createConfig({
      apiKey: "bitunix-missing-scope-key",
    }),
    rateLimitCoordinator: {
      reserve: async () => 0,
    },
  }), /requires an explicit non-secret rateLimitScope/i, "a distributed coordinator must never receive an API key as an implicit scope")
})

test("Bitunix Futures REST does not dispatch when the shared coordinator cannot reserve a UID slot", async () => {
  let requestCount = 0
  const client = new BitunixFuturesRestClient({
    config: createConfig({
      apiKey: "bitunix-coordinator-failure-key",
      rateLimitScope: "uid-scope-coordinator-failure",
    }),
    rateLimitCoordinator: {
      reserve: async () => {
        throw new Error("shared scheduler unavailable")
      },
    },
    fetchFn: async () => {
      requestCount += 1
      return {
        ok: true,
        status: 200,
        json: async () => ({
          code: 0,
          data: {},
        }),
      }
    },
  })

  await assert.rejects(
    client.request({
      method: "POST",
      path: "/api/v1/futures/trade/place_order",
      body: {
        symbol: "BTCUSDT",
      },
      stateChanging: true,
    }),
    /shared scheduler unavailable/i,
    "a failed distributed reservation must propagate instead of falling back to process-local pacing",
  )
  assert.equal(requestCount, 0, "a state-changing REST request must not be sent without a successful shared UID reservation")
})


function createScopedRateLimitTestClient({ apiKey, rateLimitScope, clock, calls }) {
  return new BitunixFuturesRestClient({
    config: createConfig({
      apiKey,
      rateLimitScope,
    }),
    rateLimitNow: () => clock.value,
    sleepFn: async (delay) => {
      clock.value += delay
    },
    fetchFn: async () => {
      calls.push({
        scope: rateLimitScope,
        time: clock.value,
      })
      return {
        ok: true,
        status: 200,
        json: async () => ({
          code: 0,
          data: {},
        }),
      }
    },
  })
}

test("Bitunix Futures REST keeps different explicit UID scopes isolated even when the API key is the same", async () => {
  const clock = { value: 0 }
  const calls = []
  const firstClient = createScopedRateLimitTestClient({
    apiKey: "bitunix-multi-scope-same-key",
    rateLimitScope: "uid-scope-isolation-a",
    clock,
    calls,
  })
  const secondClient = createScopedRateLimitTestClient({
    apiKey: "bitunix-multi-scope-same-key",
    rateLimitScope: "uid-scope-isolation-b",
    clock,
    calls,
  })

  await firstClient.request({
    method: "GET",
    path: "/api/v1/futures/account",
  })
  await secondClient.request({
    method: "GET",
    path: "/api/v1/futures/account",
  })

  assert.deepEqual(calls, [
    {
      scope: "uid-scope-isolation-a",
      time: 0,
    },
    {
      scope: "uid-scope-isolation-b",
      time: 0,
    },
  ], "distinct explicit UID scopes must not share a limiter merely because they use the same API key")
})

test("Bitunix Futures REST rejects invalid coordinator delays without dispatch", async () => {
  for (const delayMs of [-1, 1.5, Number.NaN]) {
    let requestCount = 0
    const client = new BitunixFuturesRestClient({
      config: createConfig({
        apiKey: `bitunix-invalid-coordinator-delay-${String(delayMs)}`,
        rateLimitScope: `uid-scope-invalid-delay-${String(delayMs)}`,
      }),
      rateLimitCoordinator: {
        reserve: async () => delayMs,
      },
      fetchFn: async () => {
        requestCount += 1
        return {
          ok: true,
          status: 200,
          json: async () => ({
            code: 0,
            data: {},
          }),
        }
      },
    })

    await assert.rejects(
      client.request({
        method: "GET",
        path: "/api/v1/futures/account",
      }),
      /non-negative safe-integer delay/i,
      "a coordinator must return a valid non-negative safe-integer delay before a request can be dispatched",
    )
    assert.equal(requestCount, 0, "invalid coordinator delay must never reach the exchange transport")
  }
})


test("Bitunix Futures clients sharing one scope cannot mix local-only and distributed pacing", () => {
  const config = createConfig({
    apiKey: "bitunix-mixed-scheduler-mode-key",
    rateLimitScope: "uid-scope-mixed-scheduler-mode",
  })
  const localOnlyClient = new BitunixFuturesRestClient({
    config,
  })
  assert.ok(localOnlyClient)

  assert.throws(() => new BitunixFuturesRestClient({
    config,
    rateLimitCoordinator: {
      reserve: async () => 0,
    },
  }), /must all use the same rate-limit coordinator mode/i, "one client must not bypass a distributed coordinator used by another client for the same UID scope")
})


function createRateLimitNamespaceTestClient({ apiKey, rateLimitScope, label, clock, calls }) {
  return new BitunixFuturesRestClient({
    config: createConfig({
      apiKey,
      rateLimitScope,
    }),
    rateLimitNow: () => clock.value,
    sleepFn: async (delay) => {
      clock.value += delay
    },
    fetchFn: async () => {
      calls.push({
        scope: label,
        time: clock.value,
      })
      return {
        ok: true,
        status: 200,
        json: async () => ({
          code: 0,
          data: {},
        }),
      }
    },
  })
}

test("Bitunix Futures clients sharing one UID scope must use the same coordinator instance", () => {
  const config = createConfig({
    apiKey: "bitunix-distinct-coordinator-instance-key",
    rateLimitScope: "uid-scope-distinct-coordinator-instance",
  })
  const firstCoordinator = {
    reserve: async () => 0,
  }
  const secondCoordinator = {
    reserve: async () => 0,
  }

  const firstClient = new BitunixFuturesRestClient({
    config,
    rateLimitCoordinator: firstCoordinator,
  })
  assert.ok(firstClient)

  assert.throws(() => new BitunixFuturesRestClient({
    config,
    rateLimitCoordinator: secondCoordinator,
  }), /must use the same rate-limit coordinator instance/i, "clients sharing a UID scope must not split reservations across independent coordinator instances")
})

test("Bitunix Futures REST keeps explicit UID scopes isolated from API-key fallback scopes with the same text", async () => {
  const sharedText = "same-visible-scope-identifier"
  const calls = []
  const clock = { value: 0 }
  const defaultClient = createRateLimitNamespaceTestClient({
    apiKey: sharedText,
    label: "api-key",
    clock,
    calls,
  })
  const explicitScopeClient = createRateLimitNamespaceTestClient({
    apiKey: "different-api-key",
    rateLimitScope: sharedText,
    label: "uid",
    clock,
    calls,
  })

  await Promise.all([
    defaultClient.request({
      method: "GET",
      path: "/api/v1/futures/account",
    }),
    explicitScopeClient.request({
      method: "GET",
      path: "/api/v1/futures/account",
    }),
  ])

  assert.deepEqual(calls, [
    {
      scope: "api-key",
      time: 0,
    },
    {
      scope: "uid",
      time: 0,
    },
  ], "the legacy API-key fallback namespace and explicit UID namespace must remain independent even when their identifiers have identical text")
})

test("Bitunix Futures REST preserves API-key fallback when a supplied config omits rateLimitScope", async () => {
  const clock = { value: 0 }
  const calls = []
  const createClient = (apiKey) => new BitunixFuturesRestClient({
    config: {
      ...createConfig({ apiKey }),
      rateLimitScope: undefined,
    },
    rateLimitNow: () => clock.value,
    sleepFn: async (delay) => {
      clock.value += delay
    },
    fetchFn: async () => {
      calls.push(clock.value)
      return {
        ok: true,
        status: 200,
        json: async () => ({
          code: 0,
          data: {},
        }),
      }
    },
  })
  const firstClient = createClient("bitunix-undefined-scope-key-a")
  const secondClient = createClient("bitunix-undefined-scope-key-b")

  await Promise.all([
    firstClient.request({
      method: "GET",
      path: "/api/v1/futures/account",
    }),
    secondClient.request({
      method: "GET",
      path: "/api/v1/futures/account",
    }),
  ])

  assert.deepEqual(calls, [0, 0], "configs without a rateLimitScope must retain independent API-key-derived local schedules")
})
