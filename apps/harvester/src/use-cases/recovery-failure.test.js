import assert from "node:assert/strict"
import test from "node:test"
import {
  failureResult as compatibilityFailureResult,
  recoveryFailureError as compatibilityRecoveryFailureError,
  withFailure as compatibilityWithFailure,
} from "./recovery-failure.js"
import {
  failureResult,
  recoveryFailureError,
  withFailure,
} from "../application/recovery/recovery-failure.js"

test("re-exports the application recovery failure contract without changing function identities", () => {
  assert.strictEqual(compatibilityRecoveryFailureError, recoveryFailureError)
  assert.strictEqual(compatibilityFailureResult, failureResult)
  assert.strictEqual(compatibilityWithFailure, withFailure)
})
