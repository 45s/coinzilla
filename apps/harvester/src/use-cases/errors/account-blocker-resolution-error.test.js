import assert from "node:assert/strict"
import test from "node:test"
import {
  ACCOUNT_BLOCKER_RESOLUTION_ERROR_CODES,
  AccountBlockerResolutionError,
} from "./account-blocker-resolution-error.js"

test("preserves account blocker resolution error identity, context, and cause", () => {
  const cause = new Error("account reconciliation is incomplete")
  const error = new AccountBlockerResolutionError({
    code: ACCOUNT_BLOCKER_RESOLUTION_ERROR_CODES.RECONCILIATION_INCOMPLETE,
    message: "Account blocker reconciliation is incomplete.",
    context: { accountId: "binance-primary" },
    cause,
  })

  assert.equal(error.name, "AccountBlockerResolutionError")
  assert.equal(error.code, ACCOUNT_BLOCKER_RESOLUTION_ERROR_CODES.RECONCILIATION_INCOMPLETE)
  assert.equal(error.context.accountId, "binance-primary")
  assert.equal(error.cause, cause)
})

test("supports cause-free account blocker errors and rejects invalid diagnostic data", () => {
  const error = new AccountBlockerResolutionError({
    code: ACCOUNT_BLOCKER_RESOLUTION_ERROR_CODES.NO_ACTIVE_BLOCKERS,
    message: "No active account blockers remain.",
  })

  assert.equal(error.cause, undefined)
  assert.deepEqual(error.context, {})
  assert.throws(() => new AccountBlockerResolutionError({ code: "INVALID",
message: "invalid" }), /one of/)
  assert.throws(() => new AccountBlockerResolutionError({ code: ACCOUNT_BLOCKER_RESOLUTION_ERROR_CODES.NO_ACTIVE_BLOCKERS,
message: "" }), /non-empty/)
  assert.throws(() => new AccountBlockerResolutionError({ code: ACCOUNT_BLOCKER_RESOLUTION_ERROR_CODES.NO_ACTIVE_BLOCKERS,
message: "invalid",
context: [] }), /context must be an object/)
})
