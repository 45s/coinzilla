import assert from "node:assert/strict";
import test from "node:test";

import {
  breakHtmlCommentOpeners,
  removeHtmlComments,
} from "./html-comments.js";

test("removes HTML comments using tokenizer termination semantics", () => {
  assert.equal(removeHtmlComments("<!-->visible<!-->"), "visible");
  assert.equal(removeHtmlComments("<!--->visible<!--->"), "visible");
  assert.equal(removeHtmlComments("<!--hidden--!>visible"), "visible");
  assert.equal(removeHtmlComments("before<!--unclosed"), "before");
  assert.equal(removeHtmlComments("before<!--outer <!-- nested -->after"), "beforeafter");
  assert.equal(removeHtmlComments("before<!--first\nsecond--> <!--adjacent-->after"), "before after");
});

test("separates comment openers recreated by normalization", () => {
  for (const text of ["<!--", "<!<!--", "<!#--", "<!TODO--"]) {
    assert.equal(breakHtmlCommentOpeners(text).includes("<!--"), false);
  }
});

test("preserves all text outside adjacent and overlapping comment tokens", () => {
  assert.equal(removeHtmlComments("left<!-->middle<!--->right"), "leftmiddleright");
  assert.equal(removeHtmlComments("one<!--first-->two<!--second-->three"), "onetwothree");
});
