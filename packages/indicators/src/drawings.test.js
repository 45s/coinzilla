import assert from "node:assert/strict"
import { describe, it } from "node:test"

import {
  createDrawing,
  deserializeDrawingDocument,
  serializeDrawingDocument,
} from "./index.js"

describe("createDrawing", () => {
  it("creates an immutable trend line in market coordinates", () => {
    const drawing = createDrawing({
      id: "drawing-1",
      type: "trend-line",
      anchors: [
        { time: 1_700_000_000_000, value: "100.25" },
        { time: 1_700_000_060_000, value: "105.75" },
      ],
    })

    assert.deepEqual(drawing, {
      id: "drawing-1",
      type: "trend-line",
      anchors: [
        { time: 1_700_000_000_000, value: "100.25" },
        { time: 1_700_000_060_000, value: "105.75" },
      ],
      style: {},
      locked: false,
      visible: true,
    }, "trend lines must retain timestamp/value anchors and normalized default state")
    assert.equal(Object.isFrozen(drawing), true, "drawing records must be immutable after validation")
    assert.equal(Object.isFrozen(drawing.anchors), true, "drawing anchor collections must be immutable")
    assert.equal(Object.isFrozen(drawing.anchors[0]), true, "individual market-coordinate anchors must be immutable")
  })

  it("rejects a drawing type with the wrong number of market-coordinate anchors", () => {
    assert.throws(
      () => createDrawing({
        id: "drawing-2",
        type: "trend-line",
        anchors: [{ time: 1_700_000_000_000, value: "100" }],
      }),
      RangeError,
      "a trend line must have exactly two anchors so its geometry is unambiguous",
    )
  })

  it("rejects pixel coordinates and non-decimal values at the domain boundary", () => {
    assert.throws(
      () => createDrawing({
        id: "drawing-3",
        type: "horizontal-line",
        anchors: [{ x: 120, y: 80 }],
      }),
      TypeError,
      "drawing anchors must use market timestamps and decimal values rather than renderer pixel coordinates",
    )
    assert.throws(
      () => createDrawing({
        id: "drawing-4",
        type: "horizontal-line",
        anchors: [{ time: 1_700_000_000_000, value: 100 }],
      }),
      TypeError,
      "drawing values must be exact decimal strings so serialization does not depend on floating-point conversion",
    )
  })
})

describe("drawing document serialization", () => {
  it("round-trips drawings through a versioned vendor-neutral document", () => {
    const drawings = [
      createDrawing({
        id: "trend-1",
        type: "trend-line",
        anchors: [
          { time: 1_700_000_000_000, value: "100" },
          { time: 1_700_000_060_000, value: "110" },
        ],
      }),
      createDrawing({
        id: "text-1",
        type: "text",
        anchors: [{ time: 1_700_000_120_000, value: "108.5" }],
        text: "Resistance",
      }),
    ]

    const serialized = serializeDrawingDocument({ drawings })
    const restored = deserializeDrawingDocument({ serialized })

    assert.deepEqual(restored, {
      schemaVersion: 1,
      drawings,
    }, "serialized drawing documents must preserve domain data without a chart vendor's proprietary format")
    assert.equal(Object.isFrozen(restored), true, "restored drawing documents must be immutable")
    assert.equal(Object.isFrozen(restored.drawings), true, "restored drawing collections must be immutable")
  })

  it("rejects unsupported document versions instead of silently discarding drawing data", () => {
    const serialized = JSON.stringify({
      schemaVersion: 2,
      drawings: [],
    })

    assert.throws(
      () => deserializeDrawingDocument({ serialized }),
      RangeError,
      "unknown drawing document versions must fail explicitly so persisted user drawings are not misinterpreted",
    )
  })
})
