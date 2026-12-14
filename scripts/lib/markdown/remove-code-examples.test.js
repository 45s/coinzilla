import assert from "node:assert/strict"
import test from "node:test"

import { removeCodeExamples } from "./remove-code-examples.js"

test("removes fenced examples while retaining surrounding Markdown", () => {
  const source = "Before [link](https://example.com)\n~~~js\n[ignored](https://invalid.example)\n~~~\nAfter [another](https://example.org)"
  const result = removeCodeExamples(source)

  assert.match(result, /Before \[link\]/, "links before fenced examples must remain available for scanning")
  assert.doesNotMatch(result, /invalid\.example/, "links inside fenced examples must be excluded")
  assert.match(result, /After \[another\]/, "links after fenced examples must remain available for scanning")
})

test("removes inline code spans using their matching backtick delimiter", () => {
  const delimiter = String.fromCharCode(96)
  const source = "Keep [link](https://example.com) but ignore " + delimiter + "[code](https://invalid.example)" + delimiter
  const result = removeCodeExamples(source)

  assert.match(result, /Keep \[link\]/, "ordinary Markdown links must remain available for scanning")
  assert.doesNotMatch(result, /invalid\.example/, "links inside inline code spans must be excluded")
})

test("supports tilde fences and longer closing delimiters", () => {
  const source = "~~~js\n[ignored](https://invalid.example)\n~~~~\nKeep [link](https://example.com)"
  const result = removeCodeExamples(source)

  assert.doesNotMatch(result, /invalid\.example/, "tilde-fenced examples must be excluded")
  assert.match(result, /Keep \[link\]/, "content after a valid longer closing fence must remain")
})
