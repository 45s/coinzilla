import assert from "node:assert/strict"
import test from "node:test"

import { createLegacyPositionReducerTransitionSnapshot } from "./transition-snapshot.js"

test("rejects incomplete account evidence before building a transition snapshot", () => {
  assert.throws(
    () => createLegacyPositionReducerTransitionSnapshot({
      state: {},
      createCycleId: () => "cycle-1",
      marketMetadata: { market: { id: "market-1" } },
      pairConfig: {},
      accountSnapshot: { balances: undefined },
    }),
    /requires market metadata and canonical account balances/,
    "transition planning must not infer legacy custody from incomplete account evidence",
  )
})
