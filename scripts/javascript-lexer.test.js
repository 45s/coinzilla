import assert from "node:assert/strict";
import test from "node:test";

import { maskJavaScriptNonCode } from "./javascript-lexer.js";

test("masks comments, strings, regular expressions and template text without hiding executable code", () => {
  const source = [
    "const string = 'console.log()';",
    "// console.warn()",
    "const expression = /console" + String.fromCharCode(92) + ".error/;",
    "console.info('visible');",
    "const template = `console.debug() ${console.trace()}`;",
  ].join("\n");

  const masked = maskJavaScriptNonCode(source);

  assert.equal(masked.length, source.length, "masking must preserve source offsets");
  assert.equal(masked.split("\n").length, source.split("\n").length, "masking must preserve line numbers");
  assert.doesNotMatch(masked, /console\.log|console\.warn|console\.error|console\.debug/, "non-code console references must be hidden");
  assert.match(masked, /console\.info/, "ordinary executable code must remain visible");
  assert.match(masked, /console\.trace/, "template interpolation code must remain visible");
});

test("preserves carriage returns and newlines while masking multiline comments", () => {
  const source = "before /* console.log()\r\n hidden */ after\r\nconsole.info()";
  const masked = maskJavaScriptNonCode(source);

  assert.equal(masked.length, source.length);
  assert.equal(masked.split("\n").length, source.split("\n").length);
  assert.match(masked, /console\.info/);
  assert.doesNotMatch(masked, /console\.log/);
});
