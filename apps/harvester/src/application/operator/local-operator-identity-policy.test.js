import assert from "node:assert/strict"
import test from "node:test"

import {
  hasControlCharacters,
  LOCAL_OPERATOR_ID_PATTERN,
} from "./local-operator-identity-policy.js"

test("accepts only canonical local OS account identifiers", () => {
  assert.equal(LOCAL_OPERATOR_ID_PATTERN.test("operator-45s"), true)
  assert.equal(LOCAL_OPERATOR_ID_PATTERN.test("operator.name"), true)
  assert.equal(LOCAL_OPERATOR_ID_PATTERN.test("ab"), false)
  assert.equal(LOCAL_OPERATOR_ID_PATTERN.test("operator name"), false)
  assert.equal(LOCAL_OPERATOR_ID_PATTERN.test("operator/name"), false)
})

test("detects ASCII control characters without coercing non-string input", () => {
  assert.equal(hasControlCharacters("printable operator reason"), false)
  assert.equal(hasControlCharacters("line one\nline two"), true)
  assert.equal(hasControlCharacters("value\u007f"), true)
  assert.equal(hasControlCharacters(42), false)
  assert.equal(hasControlCharacters(null), false)
})
