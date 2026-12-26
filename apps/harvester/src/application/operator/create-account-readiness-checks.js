import { createCheck, isTimestamp, ageMs } from "./readiness-report-primitives.js"

const UNSAFE_USER_DATA_STATUSES = new Set([
  "CONNECTIONCLOSED",
  "RECOVERING",
  "RECOVERED",
  "RECOVERYFAILED",
  "TERMINATED",
  "RPCERROR",
  "EXECUTIONNORMALIZATIONFAILED",
  "INVALIDEVENT",
  "EXECUTIONACCOUNTINGFAILED",
])


function normalizeUserDataStatus(status) {
  return String(status ?? "").replace(/[^a-zA-Z]/g, "").toUpperCase()
}


function createAccountPreflightCheck({ inputs, runtime, observedAt } = {}) {
  const preflight = inputs.account?.preflight
  if (!preflight && runtime.startupBoundary !== true) {
    return createCheck({
      id: "account.preflight",
      scope: "ACCOUNT",
      status: "NOT_APPLICABLE",
      code: "ACCOUNT_PREFLIGHT_NOT_IN_OPERATOR_SNAPSHOT",
      message: "The account PREFLIGHT audit is a startup-boundary fact and is not re-inferred by this operator query.",
      expected: "A durable account PREFLIGHT snapshot is verified during startup.",
      remediation: "Inspect startup diagnostics for the authoritative account PREFLIGHT result.",
      observedAt,
      blocksTrading: false,
    })
  }
  const accountPreflight = preflight ?? {}
  const complete = accountPreflight.completed === true &&
    accountPreflight.durable === true &&
    isTimestamp(accountPreflight.sourceTime) &&
    Number.isSafeInteger(accountPreflight.balanceCount)
  let status = "BLOCKED"
  let code = "ACCOUNT_PREFLIGHT_INCOMPLETE"
  let message = "The account PREFLIGHT snapshot or its durability barrier is incomplete."
  if (complete) {
    status = "PASS"
    code = "ACCOUNT_PREFLIGHT_COMPLETE"
    message = "The account PREFLIGHT snapshot completed its existing durability barrier."
  }
  return createCheck({
    id: "account.preflight",
    scope: "ACCOUNT",
    status,
    code,
    message,
    expected: "A complete account snapshot with a valid source timestamp and durable audit flush.",
    remediation: "Inspect account snapshot retrieval, lifecycle-event publication and the existing Journal PREFLIGHT flush barrier.",
    observedAt,
    details: {
      completed: accountPreflight.completed === true,
      durable: accountPreflight.durable === true,
      sourceTime: isTimestamp(accountPreflight.sourceTime) ? accountPreflight.sourceTime : null,
      ageMs: ageMs({ observedAt,
timestamp: accountPreflight.sourceTime }),
      balanceCount: Number.isSafeInteger(accountPreflight.balanceCount) ? accountPreflight.balanceCount : null,
    },
  })
}


function isExternalOrderOnlyAudit({ openOrders } = {}) {
  const symbols = openOrders.unownedSymbols
  const reasons = openOrders.blockReasons
  if (!Array.isArray(symbols) || symbols.length === 0 || !Array.isArray(reasons) || reasons.length === 0) {
    return false
  }
  return reasons.every((reason) => String(reason).startsWith("UNOWNED_OPEN_ORDERS"))
}


function getOpenOrdersAuditOutcome({ openOrderState, complete, externalOrderOnly } = {}) {
  if (complete && externalOrderOnly) {
    return {
      status: "WARNING",
      code: "UNOWNED_EXTERNAL_ORDERS_OBSERVED",
      message: "The account snapshot contains unowned external orders; existing per-market policy determines impact.",
      blocksTrading: false,
    }
  }
  if (complete && (openOrderState.blockReasons?.length ?? 0) === 0) {
    return {
      status: "PASS",
      code: "ACCOUNT_OPEN_ORDERS_AUDITED",
      message: "The account-wide open-order PREFLIGHT audit completed and was durably recorded.",
      blocksTrading: false,
    }
  }
  return {
    status: "BLOCKED",
    code: "ACCOUNT_OPEN_ORDERS_AUDIT_INCOMPLETE",
    message: "The account-wide open-order audit is incomplete or contains an unresolved condition.",
    blocksTrading: true,
  }
}


function createOpenOrdersCheck({ inputs, runtime, observedAt } = {}) {
  const openOrders = inputs.account?.openOrders
  if (!openOrders && runtime.startupBoundary !== true) {
    return createCheck({
      id: "account.open-orders",
      scope: "ACCOUNT",
      status: "NOT_APPLICABLE",
      code: "OPEN_ORDERS_NOT_IN_OPERATOR_SNAPSHOT",
      message: "The account-wide open-order PREFLIGHT audit is a startup-boundary fact and is not re-inferred by this operator query.",
      expected: "A complete durable account-wide open-order audit is verified during startup.",
      remediation: "Inspect startup diagnostics for the authoritative open-order audit result.",
      observedAt,
      blocksTrading: false,
    })
  }
  const openOrderState = openOrders ?? {}
  const externalOrderOnly = isExternalOrderOnlyAudit({ openOrders: openOrderState })
  const complete = openOrderState.completed === true &&
    openOrderState.durable === true &&
    isTimestamp(openOrderState.observedAt) &&
    Number.isSafeInteger(openOrderState.orderCount)
  const outcome = getOpenOrdersAuditOutcome({
    openOrderState,
    complete,
    externalOrderOnly,
  })
  return createCheck({
    id: "account.open-orders",
    scope: "ACCOUNT",
    ...outcome,
    expected: "A complete, durable account-wide open-order snapshot with ownership classification.",
    remediation: externalOrderOnly
      ? "Review affected symbols and their externalOrdersPolicy; do not adopt, cancel or modify these orders automatically."
      : "Complete the approved account-wide open-order audit and resolve non-external-order reconciliation blockers.",
    observedAt,
    details: {
      completed: openOrderState.completed === true,
      durable: openOrderState.durable === true,
      phase: openOrderState.phase ?? null,
      observedAt: isTimestamp(openOrderState.observedAt) ? openOrderState.observedAt : null,
      ageMs: ageMs({ observedAt,
timestamp: openOrderState.observedAt }),
      orderCount: Number.isSafeInteger(openOrderState.orderCount) ? openOrderState.orderCount : null,
      unownedSymbols: Array.isArray(openOrderState.unownedSymbols) ? openOrderState.unownedSymbols : [],
      blockReasons: Array.isArray(openOrderState.blockReasons) ? openOrderState.blockReasons : [],
      externalOrderOnly,
    },
  })
}


function getAccountSafetyOutcome({ blocker, runtimeSafetyHalt } = {}) {
  if (runtimeSafetyHalt || blocker?.scope === "ACCOUNT") {
    return {
      status: "BLOCKED",
      code: blocker?.reason ?? "ACCOUNT_SAFETY_HALT_REQUIRED",
      message: "An existing account-scoped safety blocker prohibits trading activation.",
      blocksTrading: true,
    }
  }
  if (blocker) {
    return {
      status: "WARNING",
      code: blocker.reason ?? "NON_ACCOUNT_SAFETY_BLOCKER_ACTIVE",
      message: "A non-account-scoped safety condition is active; its owning scope remains responsible for enforcement.",
      blocksTrading: false,
    }
  }
  return {
    status: "PASS",
    code: "ACCOUNT_SAFETY_CLEAR",
    message: "No account-scoped safety blocker is active.",
    blocksTrading: false,
  }
}


function createAccountSafetyCheck({ inputs, runtime, observedAt } = {}) {
  const blocker = inputs.accountSafety?.blocker ?? null
  const runtimeSafetyHalt = runtime.userData?.safetyHaltRequired === true
  if (!inputs.accountSafety && !runtimeSafetyHalt && runtime.startupBoundary !== true) {
    return createCheck({
      id: "account.safety-blocker",
      scope: "ACCOUNT",
      status: "NOT_APPLICABLE",
      code: "ACCOUNT_SAFETY_NOT_IN_OPERATOR_SNAPSHOT",
      message: "The account safety-blocker projection was not included in this operator snapshot.",
      expected: "Account-scoped safety blockers are checked at startup and enforced by existing runtime gates.",
      remediation: "Inspect the owning safety workflow if a separate account blocker is reported.",
      observedAt,
      blocksTrading: false,
    })
  }
  return createCheck({
    id: "account.safety-blocker",
    scope: "ACCOUNT",
    ...getAccountSafetyOutcome({ blocker,
runtimeSafetyHalt }),
    expected: "No ACCOUNT-scoped safety blocker remains active.",
    remediation: "Resolve the existing safety blocker through its owning recovery or operator workflow.",
    observedAt,
    details: {
      scope: blocker?.scope ?? null,
      reason: blocker?.reason ?? null,
      blockerId: blocker?.blockerId ?? null,
    },
  })
}


function isUserDataReconciliationRequired({ userData, runtimeUserData, userDataStatus } = {}) {
  return userData.preflightComplete !== true && (
    userData.requiresReconciliation === true ||
    runtimeUserData.requiresReconciliation === true ||
    userDataStatus === "AUTHORITATIVE_RECONCILIATION_REQUIRED"
  )
}


function hasUnsafeUserDataState({ userData, runtimeUserData, reconciliationRequired, userDataStatus } = {}) {
  const unsafeFacts = [
    userData.accountingFailed === true,
    runtimeUserData.accountingFailed === true,
    userData.streamUnsafe === true,
    runtimeUserData.streamUnsafe === true,
    userData.pendingRecovery === true,
    runtimeUserData.pendingRecovery === true,
    userData.safetyHaltRequired === true,
    runtimeUserData.safetyHaltRequired === true,
    userData.retryableRecoveryFailure === true,
    runtimeUserData.retryableRecoveryFailure === true,
  ]
  return unsafeFacts.some(Boolean) ||
    reconciliationRequired ||
    UNSAFE_USER_DATA_STATUSES.has(normalizeUserDataStatus(userDataStatus))
}


function isUserDataReadinessComplete({ evidenceAvailable, userData, runtime, runtimeUserData, unsafe } = {}) {
  if (evidenceAvailable) {
    return userData.subscriptionEstablished === true &&
      userData.preflightComplete === true &&
      !unsafe &&
      (runtime.tradingEnabled !== true || runtimeUserData.ready === true || runtime.startupBoundary === true)
  }
  return runtime.startupBoundary !== true &&
    runtime.tradingEnabled === true &&
    runtimeUserData.ready === true &&
    !unsafe
}


function getUserDataReadinessOutcome({ evidenceAvailable, runtime, runtimeUserData, ready, unsafe, reconciliationRequired } = {}) {
  if (!evidenceAvailable && runtime.startupBoundary !== true && runtime.tradingEnabled !== true) {
    return {
      status: "NOT_APPLICABLE",
      code: "USER_DATA_NOT_REQUIRED",
      message: "Trading is disabled; the user-data trading gate is not required for this operator snapshot.",
    }
  }
  if (ready) {
    return evidenceAvailable
      ? {
        status: "PASS",
        code: "USER_DATA_PREFLIGHT_COMPLETE",
        message: "User-data subscription, account PREFLIGHT and queued-event reconciliation are complete.",
      }
      : {
        status: "PASS",
        code: "USER_DATA_GATE_OPEN",
        message: "The existing user-data trading-readiness gate is open.",
      }
  }
  if (reconciliationRequired) {
    return {
      status: "BLOCKED",
      code: "AUTHORITATIVE_RECONCILIATION_REQUIRED",
      message: "User-data recovery or reconciliation remains unresolved.",
    }
  }
  if (unsafe) {
    return {
      status: "BLOCKED",
      code: "USER_DATA_RECONCILIATION_UNSAFE",
      message: "User-data synchronization or accounting state is unsafe.",
    }
  }
  if (runtime.tradingEnabled === true && runtimeUserData.ready !== true && runtime.startupBoundary !== true) {
    return {
      status: "BLOCKED",
      code: "USER_DATA_NOT_READY",
      message: "The existing user-data trading-readiness gate is closed.",
    }
  }
  return {
    status: "BLOCKED",
    code: "USER_DATA_PREFLIGHT_INCOMPLETE",
    message: "User-data subscription or authoritative PREFLIGHT reconciliation evidence is incomplete.",
  }
}


function getUserDataSafetyFacts({ runtime, inputs } = {}) {
  const userData = inputs.userData ?? {}
  const runtimeUserData = runtime.userData ?? {}
  const evidenceAvailable = Boolean(inputs.userData)
  const userDataStatus = userData.status ?? runtimeUserData.status ?? "UNKNOWN"
  const reconciliationRequired = isUserDataReconciliationRequired({
    userData,
    runtimeUserData,
    userDataStatus,
  })
  const unsafe = hasUnsafeUserDataState({
    userData,
    runtimeUserData,
    reconciliationRequired,
    userDataStatus,
  })
  const ready = isUserDataReadinessComplete({
    evidenceAvailable,
    userData,
    runtime,
    runtimeUserData,
    unsafe,
  })
  return {
    userData,
    runtimeUserData,
    evidenceAvailable,
    userDataStatus,
    ...getUserDataReadinessOutcome({
      evidenceAvailable,
      runtime,
      runtimeUserData,
      ready,
      unsafe,
      reconciliationRequired,
    }),
  }
}


function createUserDataDetails({ facts, runtime, observedAt } = {}) {
  const { userData, runtimeUserData, evidenceAvailable, userDataStatus } = facts
  const lastStatusEventAt = userData.lastStatusEventAt ?? runtimeUserData.lastEventAt
  return {
    subscriptionEstablished: evidenceAvailable ? userData.subscriptionEstablished === true : null,
    preflightComplete: evidenceAvailable ? userData.preflightComplete === true : null,
    ready: runtimeUserData.ready === true,
    activationDeferred: userData.tradingActivationDeferred === true,
    activationPending: runtime.startupBoundary === true && runtimeUserData.ready !== true,
    status: userDataStatus,
    requiresReconciliation: userData.requiresReconciliation === true || runtimeUserData.requiresReconciliation === true,
    accountingFailed: userData.accountingFailed === true || runtimeUserData.accountingFailed === true,
    streamUnsafe: userData.streamUnsafe === true || runtimeUserData.streamUnsafe === true,
    pendingRecovery: userData.pendingRecovery === true || runtimeUserData.pendingRecovery === true,
    safetyHaltRequired: userData.safetyHaltRequired === true || runtimeUserData.safetyHaltRequired === true,
    retryableRecoveryFailure: userData.retryableRecoveryFailure === true || runtimeUserData.retryableRecoveryFailure === true,
    lastStatusEventAt: isTimestamp(lastStatusEventAt) ? lastStatusEventAt : null,
    lastStatusEventAgeMs: ageMs({ observedAt,
timestamp: lastStatusEventAt }),
  }
}

function createUserDataCheck({ runtime, inputs, observedAt } = {}) {
  const facts = getUserDataSafetyFacts({ runtime,
inputs })
  return createCheck({
    id: "user-data.reconciliation",
    scope: "ACCOUNT",
    status: facts.status,
    code: facts.code,
    message: facts.message,
    expected: facts.evidenceAvailable
      ? "An established stream, completed authoritative PREFLIGHT reconciliation and no recovery/accounting blockers."
      : "The existing userDataState.ready gate remains open; startup-only reconciliation provenance is not rechecked by this operator read.",
    remediation: "Restore user-data delivery, complete authoritative account/open-order reconciliation and verify queued events are drained.",
    observedAt,
    sourceOfTruth: facts.evidenceAvailable
      ? undefined
      : "Existing userDataState.ready gate; startup reconciliation provenance is not included in this operator read",
    details: createUserDataDetails({ facts,
runtime,
observedAt }),
  })
}



export function createAccountReadinessChecks({ runtime, inputs, observedAt } = {}) {
  return [
    createAccountPreflightCheck({
      inputs,
      runtime,
      observedAt,
    }),
    createOpenOrdersCheck({
      inputs,
      runtime,
      observedAt,
    }),
    createAccountSafetyCheck({
      inputs,
      runtime,
      observedAt,
    }),
    createUserDataCheck({
      runtime,
      inputs,
      observedAt,
    }),
  ]
}

