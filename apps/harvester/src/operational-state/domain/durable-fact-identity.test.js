import assert from "node:assert/strict"
import test from "node:test"
import {
  MAX_FACT_ID_LENGTH,
  SHA256_PATTERN,
  requireNonEmptyString,
} from "./durable-fact-identity.js"

test("exports neutral durable-fact identity bounds", () => {
  assert.equal(MAX_FACT_ID_LENGTH, 256)
  assert.equal(SHA256_PATTERN.test("a".repeat(64)), true)
  assert.equal(SHA256_PATTERN.test("g".repeat(64)), false)
  assert.equal(SHA256_PATTERN.test("A".repeat(64)), false)
})

test("requires canonical non-empty identity strings within the supplied bound", () => {
  assert.equal(
    requireNonEmptyString({
      value: "fact-1",
      field: "factId",
    }),
    "fact-1",
  )
  const maximumLengthValue = "x".repeat(MAX_FACT_ID_LENGTH)
  assert.equal(
    requireNonEmptyString({
      value: maximumLengthValue,
      field: "factId",
      maxLength: MAX_FACT_ID_LENGTH,
    }),
    maximumLengthValue,
  )
  assert.throws(
    () => requireNonEmptyString({
      value: "",
      field: "factId",
    }),
    /canonical non-empty string/,
  )
  assert.throws(
    () => requireNonEmptyString({
      value: " padded ",
      field: "factId",
    }),
    /canonical non-empty string/,
  )
  assert.throws(
    () => requireNonEmptyString({
      value: "x".repeat(4),
      field: "factId",
      maxLength: 3,
    }),
    /canonical non-empty string/,
  )
})
