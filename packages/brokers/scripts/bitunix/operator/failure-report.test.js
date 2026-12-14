import assert from "node:assert/strict"
import { PassThrough } from "node:stream"
import test from "node:test"
import { reportBitunixOperatorFailure } from "./failure-report.js"

test("redacts credentials and prints structured failure metadata and safety guidance", () => {
  const stderr = new PassThrough()
  const output = []
  stderr.on("data", (chunk) => output.push(chunk.toString()))
  reportBitunixOperatorFailure({
    error: {
      message: "request failed with private-key",
      code: "BROKER_FAILURE",
      exchangeCode: "10001",
      status: 401,
      kind: "authentication",
    },
    env: {
      BITUNIX_API_KEY: "private-key",
      BITUNIX_API_SECRET: "private-secret",
    },
    stderr,
    label: "Bitunix order attempt stopped",
    safetyInstruction: "Do not retry an ambiguous mutation.",
  })
  const text = output.join("")
  assert.match(text, /Bitunix order attempt stopped: request failed with \\[REDACTED\\]/, "operator failure output must redact secrets in the main error message")
  assert.match(text, /Broker error code: BROKER_FAILURE/, "operator failure output must include the structured broker error code")
  assert.match(text, /Bitunix exchange code: 10001/, "operator failure output must include the exchange error code")
  assert.match(text, /HTTP status: 401/, "operator failure output must include the HTTP status")
  assert.match(text, /Error kind: authentication/, "operator failure output must include the classified error kind")
  assert.match(text, /Do not retry an ambiguous mutation\\./, "operator failure output must retain the safety instruction")
  assert.doesNotMatch(text, /private-(?:key|secret)/, "operator failure output must never expose configured API credentials")
})
