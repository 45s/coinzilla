import assert from "node:assert/strict"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { assertPathsDoNotOverlap, isPathWithin } from "./archive-paths.js"

test("recognizes equal, nested and unrelated paths", () => {
  const root = path.join(os.tmpdir(), "coinzilla-archive-paths")
  assert.equal(isPathWithin({
    parent: root,
    candidate: root,
  }), true)
  assert.equal(isPathWithin({
    parent: root,
    candidate: path.join(root, "logs"),
  }), true)
  assert.equal(isPathWithin({
    parent: root,
    candidate: path.join(root, "..", "other"),
  }), false)
})

test("rejects equal and nested archive source/output paths", () => {
  const root = path.join(os.tmpdir(), "coinzilla-archive-paths")
  assert.throws(
    () => assertPathsDoNotOverlap({
      firstPath: root,
      secondPath: path.join(root, "archive"),
    }),
    /must not overlap/,
  )
  assert.throws(
    () => assertPathsDoNotOverlap({
      firstPath: root,
      secondPath: root,
    }),
    /must not overlap/,
  )
  assert.doesNotThrow(
    () => assertPathsDoNotOverlap({
      firstPath: root,
      secondPath: path.join(root, "..", "archive"),
    }),
  )
})
