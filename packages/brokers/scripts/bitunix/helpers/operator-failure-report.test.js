import assert from "node:assert/strict"
import { PassThrough } from "node:stream"
import test from "node:test"
import { reportBitunixOperatorFailure } from "./operator-failure-report.js"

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
  assert.match(text, /Bitunix order attempt stopped: request failed with \[REDACTED\]/)
  assert.match(text, /Broker error code: BROKER_FAILURE/)
  assert.match(text, /Bitunix exchange code: 10001/)
  assert.match(text, /HTTP status: 401/)
  assert.match(text, /Error kind: authentication/)
  assert.match(text, /Do not retry an ambiguous mutation\./)
  assert.doesNotMatch(text, /private-(?:key|secret)/)
})
