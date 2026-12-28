import assert from "node:assert/strict"
import test from "node:test"
import { sha256DurableFactValue } from "./durable-fact-hash.js"

test("calculates the canonical SHA-256 digest of UTF-8 fact identity data", () => {
  assert.equal(
    sha256DurableFactValue("abc"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  )
})
