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

  assert.equal(error.name, "AccountBlockerResolutionError", "Account blocker failures must expose their owning error type.")
  assert.equal(error.code, ACCOUNT_BLOCKER_RESOLUTION_ERROR_CODES.RECONCILIATION_INCOMPLETE, "Account blocker failures must preserve their stable resolution error code.")
  assert.equal(error.context.accountId, "binance-primary", "Account blocker failures must preserve safe account context.")
  assert.equal(error.cause, cause, "Account blocker failures must preserve the original reconciliation failure as cause.")
})

test("supports cause-free account blocker errors and rejects invalid diagnostic data", () => {
  const error = new AccountBlockerResolutionError({
    code: ACCOUNT_BLOCKER_RESOLUTION_ERROR_CODES.NO_ACTIVE_BLOCKERS,
    message: "No active account blockers remain.",
  })

  assert.equal(error.cause, undefined, "Cause-free account blocker errors must not fabricate an underlying cause.")
  assert.deepEqual(error.context, {}, "Account blocker errors without context must expose an empty safe context.")
  assert.throws(
    () => new AccountBlockerResolutionError({
      code: "INVALID",
      message: "invalid",
    }),
    /one of/,
    "Account blocker errors must reject codes outside the owned error-code catalogue.",
  )
  assert.throws(
    () => new AccountBlockerResolutionError({
      code: ACCOUNT_BLOCKER_RESOLUTION_ERROR_CODES.NO_ACTIVE_BLOCKERS,
      message: "",
    }),
    /non-empty/,
    "Account blocker errors must reject an empty diagnostic message.",
  )
  assert.throws(
    () => new AccountBlockerResolutionError({
      code: ACCOUNT_BLOCKER_RESOLUTION_ERROR_CODES.NO_ACTIVE_BLOCKERS,
      message: "invalid",
      context: [],
    }),
    /context must be an object/,
    "Account blocker errors must reject non-object diagnostic context.",
  )
})
