import assert from "node:assert/strict"
import test from "node:test"
import { sha256Utf8 } from "./sha256.js"

test("calculates the canonical SHA-256 digest of UTF-8 text", () => {
  assert.equal(
    sha256Utf8("abc"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  )
})
