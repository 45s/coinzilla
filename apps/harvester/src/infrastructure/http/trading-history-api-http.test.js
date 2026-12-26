import assert from "node:assert/strict"
import test from "node:test"
import { createRequestError,
  createResponseHeaders,
  sendJson,
  sendApiError,
  parseListQuery,
  decodeRecordId,
  sendQueryResult } from "./trading-history-api-http.js"

function response() {
  return { destroyed: false,
    writableEnded: false,
    tradingHistoryOrigin: "http://localhost:4200",
    writeHead(...args) { const [status, headers] = args; this.status = status; this.headers = headers },
    end(body) { this.body = body } }
}

test("creates typed request errors and only reflects local dashboard origins", () => {
  const cause = new Error("invalid")
  assert.equal(createRequestError({ message: "bad",
    code: "BAD",
    cause }).cause, cause)
  assert.equal(createResponseHeaders({ origin: "http://localhost:4200" })["Access-Control-Allow-Origin"], "http://localhost:4200")
  assert.equal(createResponseHeaders({ origin: "https://attacker.example" })["Access-Control-Allow-Origin"], undefined)
})

test("sends JSON safely and does not write to completed responses", () => {
  const target = response()
  sendJson({ response: target,
    status: 200,
    body: { ok: true } })
  assert.equal(target.status, 200)
  assert.deepEqual(JSON.parse(target.body), { ok: true })
  const completed = { destroyed: true,
    writeHead() { assert.fail() },
    end() { assert.fail() } }
  sendJson({ response: completed,
    status: 200,
    body: {} })
})

test("parses allowed filters and strict pagination while rejecting duplicates and malformed values", () => {
  const parsed = parseListQuery({ searchParams: new URLSearchParams("symbol=BTCUSDT&limit=10&offset=2"),
    allowedFilters: new Set(["symbol"]) })
  assert.deepEqual(parsed, { filters: { symbol: "BTCUSDT" },
    pagination: { limit: 10,
    offset: 2 } })
  assert.throws(() => parseListQuery({ searchParams: new URLSearchParams("unknown=x"),
    allowedFilters: new Set() }), (error) => error.code === "HARVESTER_TRADING_HISTORY_QUERY_INVALID")
  assert.throws(() => parseListQuery({ searchParams: new URLSearchParams("symbol=BTC&symbol=ETH"),
    allowedFilters: new Set(["symbol"]) }), /filter parameters are invalid/)
  assert.throws(() => parseListQuery({ searchParams: new URLSearchParams("limit=1.5"),
    allowedFilters: new Set() }), /pagination parameters are invalid/)
  assert.throws(() => parseListQuery({ searchParams: new URLSearchParams("offset=9007199254740992"),
    allowedFilters: new Set() }), /pagination parameters are invalid/)
})

test("decodes record IDs and rejects malformed, blank and oversized identifiers", () => {
  assert.equal(decodeRecordId({ encodedId: "order%3A123" }), "order:123")
  for (const encodedId of ["%", "%20", "a".repeat(513)]) {
    assert.throws(() => decodeRecordId({ encodedId }), (error) => error.code === "HARVESTER_TRADING_HISTORY_RECORD_ID_INVALID")
  }
})

test("maps query outcomes to stable HTTP status codes and response bodies", () => {
  for (const [code, status] of [["HARVESTER_TRADING_HISTORY_QUERY_INVALID", 400], ["HARVESTER_TRADING_HISTORY_PERSISTENCE_UNAVAILABLE", 503], ["OTHER", 500]]) {
    const target = response()
    sendQueryResult({ response: target,
      result: { ok: false,
      errors: [{ code }] } })
    assert.equal(target.status, status)
    assert.equal(JSON.parse(target.body).error.code, code)
  }
  const missing = response()
  sendQueryResult({ response: missing,
    result: { ok: true,
    data: null },
    notFound: true })
  assert.equal(missing.status, 404)
  const success = response()
  sendQueryResult({ response: success,
    result: { ok: true,
    data: [] } })
  assert.equal(success.status, 200)
  const error = response()
  sendApiError({ response: error,
    status: 401,
    code: "UNAUTHORIZED",
    message: "Unauthorized" })
  assert.equal(error.status, 401)
})
