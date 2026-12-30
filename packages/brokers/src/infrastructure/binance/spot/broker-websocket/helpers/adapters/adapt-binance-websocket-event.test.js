import test from "node:test"
import assert from "node:assert/strict"
import { adaptBinanceWebSocketEvent } from "./adapt-binance-websocket-event.js"

test("preserves both Binance execution-report client order identifiers", () => {
  const event = adaptBinanceWebSocketEvent({
    e: "executionReport",
E: 1730000000000,
s: "ZROUSDT",
c: "CU5G5c9IZgepakVzo3Z3kw",
C: "h-ZROUSDT-1",
S: "BUY",
o: "LIMIT",
f: "GTC",
q: "5",
p: "1.885",
x: "CANCELED",
X: "CANCELED",
i: 666845,
T: 1730000000000,
l: "0",
z: "0",
L: "0",
n: "0",
N: null,
t: -1,
m: false,
O: 1730000000000,
Z: "0",
Y: "0",
  })

  assert.equal(event.eventType, "executionReport")
  assert.equal(event.executionType, "CANCELED")
  assert.equal(event.clientOrderId, "CU5G5c9IZgepakVzo3Z3kw")
  assert.equal(event.originalClientOrderId, "h-ZROUSDT-1")
  assert.equal(event.executedOrder.id, "666845")
  assert.equal(event.executedOrder.clientOrderId, "CU5G5c9IZgepakVzo3Z3kw")
})

 
test("uses Binance transaction time rather than event publication time for fills", () => {
  const transactionTime = 1_793_829_102_377
  const eventPublicationTime = transactionTime + 1
  const event = adaptBinanceWebSocketEvent({
    e: "executionReport",
E: eventPublicationTime,
s: "ZROUSDT",
c: "h-harvester-1",
C: "previous-client-1",
S: "BUY",
o: "LIMIT",
f: "GTC",
q: "5",
p: "1.82",
x: "TRADE",
X: "FILLED",
i: 699693,
T: transactionTime,
l: "5",
z: "5",
L: "1.816",
n: "0.005",
N: "ZRO",
t: 10259,
m: false,
O: transactionTime - 10,
Z: "9.08",
Y: "9.08",
  })

  assert.equal(event.fill.clientOrderId, "h-harvester-1")
  assert.equal(event.originalClientOrderId, "previous-client-1")
  assert.equal(event.fill.time, transactionTime)
  assert.notEqual(event.fill.time, eventPublicationTime)
})

test("preserves bounded allowlisted Binance execution-report evidence without copying arbitrary fields", () => {
  const event = adaptBinanceWebSocketEvent({
    e: "executionReport",
E: 1730000000000,
T: 1730000000001,
s: "DOGEUSDT",
c: "h-DOGEUSDT-8",
C: "h-DOGEUSDT-7",
S: "SELL",
o: "LIMIT",
f: "GTC",
q: "10",
p: "0.15",
x: "TRADE",
X: "PARTIALLY_FILLED",
i: 12345,
l: "4",
z: "4",
L: "0.15",
n: "0.0006",
N: "USDT",
t: 98765,
m: true,
Z: "0.6",
Y: "0.6",
apiKey: "secret",
signature: "secret",
  })
  assert.equal(event.brokerEvidence.schemaVersion, 1)
  assert.equal(event.brokerEvidence.cumulativeQuoteQuantity, "0.6")
  assert.equal(event.brokerEvidence.commissionAmount, "0.0006")
  assert.equal(event.brokerEvidence.tradeId, 98765)
  assert.equal(JSON.stringify(event.brokerEvidence).includes("secret"), false)
})

test("returns unknown events unchanged without logging side effects", () => {
  const message = { e: "unknownEvent",
payload: { value: 1 } }
  assert.equal(adaptBinanceWebSocketEvent(message), message)
})

test("unknown prototype keys are returned unchanged", () => {
  const message = {
    e: "toString",
    payload: "original",
  }
  assert.equal(adaptBinanceWebSocketEvent(message), message)
})
