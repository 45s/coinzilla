import { assertDecimalString, compareDecimal } from "@coinzilla/utils"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"

export { resolveSellEligibility }

function hasRecoveryInventory({ recoveryPosition }) {
  if (recoveryPosition === undefined || recoveryPosition === null) {
    return false
  }
  assertDecimalString({
    value: recoveryPosition.quantity,
    field: "recoveryPosition.quantity",
  })
  return compareDecimal({
    left: recoveryPosition.quantity,
    right: "0",
  }) > 0
}

function createSellOrderEligibilityGates({
  partiallyFilledRecoveryBuyCount,
  blockingActiveOrderCount,
  blockingOrderSides,
} = {}) {
  return [
    {
      code: "BLOCKING_ACTIVE_ORDERS_ABSENT",
      passed: blockingActiveOrderCount === 0,
      reason: blockingActiveOrderCount === 0
        ? null
        : `${blockingActiveOrderCount} blocking active order(s) are present (${blockingOrderSides.map((side) => `active ${side} order`).join(", ")}); SELL requires no blocking active orders.`,
    },
    {
      code: "AT_MOST_ONE_PARTIALLY_FILLED_RECOVERY_BUY",
      passed: partiallyFilledRecoveryBuyCount <= 1,
      reason: partiallyFilledRecoveryBuyCount <= 1
        ? null
        : `${partiallyFilledRecoveryBuyCount} partially filled recovery BUY orders are active; SELL permits at most 1.`,
    },
  ]
}

function createSellCycleEligibilityGates({ snapshot } = {}) {
  const cycleStatus = snapshot.cycleState?.status ?? "MISSING"
  return [{
    code: "CYCLE_ACCUMULATING",
    passed: cycleStatus === "ACCUMULATING",
    reason: cycleStatus === "ACCUMULATING"
      ? null
      : `Recovery cycle status is ${cycleStatus}; SELL requires ACCUMULATING.`,
  }]
}

function createSellRuntimeEligibilityGates({ snapshot } = {}) {
  return [
    {
      code: "STRATEGY_RUNNING",
      passed: snapshot.strategyStopped === false,
      reason: snapshot.strategyStopped === false
        ? null
        : `strategyStopped is ${snapshot.strategyStopped}; SELL requires false.`,
    },
    {
      code: "SELL_ADMISSION_OPEN",
      passed: snapshot.sellAdmissionBlocked === false,
      reason: snapshot.sellAdmissionBlocked === false
        ? null
        : `sellAdmissionBlocked is ${snapshot.sellAdmissionBlocked}; SELL requires false.`,
    },
    {
      code: "MARKET_UNPAUSED",
      passed: snapshot.marketPaused === false,
      reason: snapshot.marketPaused === false
        ? null
        : `marketPaused is ${snapshot.marketPaused}; SELL requires false.`,
    },
    {
      code: "RECONCILIATION_COMPLETE",
      passed: snapshot.reconciliationComplete === true,
      reason: snapshot.reconciliationComplete === true
        ? null
        : `reconciliationComplete is ${snapshot.reconciliationComplete}; SELL requires true.`,
    },
  ]
}

function createSellInventoryEligibilityGate({ recoveryInventoryPresent, recoveryQuantity }) {
  return {
    code: "RECOVERY_INVENTORY_PRESENT",
    passed: recoveryInventoryPresent,
    reason: recoveryInventoryPresent
      ? null
      : `recovery inventory quantity is ${recoveryQuantity}; SELL requires a positive quantity.`,
  }
}

function createSellEligibilityReason(failedGates) {
  if (failedGates.length === 0) {
    return "SELL is eligible: all order, cycle, admission, reconciliation and inventory gates passed."
  }
  const failedGateCodes = failedGates.map(({ code }) => code).join(", ")
  return `SELL is not eligible because ${failedGates.length} eligibility gates failed: ${failedGateCodes}.`
}

function resolveSellEligibility({ snapshot }) {
  const { activeOrders, recoveryPosition } = snapshot
  const partiallyFilledRecoveryBuyOrders = activeOrders.filter((order) =>
    order.side === "BUY" &&
    order.ownership?.strategyId === StrategyId.LEGACY_POSITION_REDUCER &&
    order.status === "PARTIALLY_FILLED")
  const blockingActiveOrders = activeOrders.filter((order) =>
    order.side !== "BUY" ||
    order.ownership?.strategyId !== StrategyId.LEGACY_POSITION_REDUCER ||
    order.status !== "PARTIALLY_FILLED")
  const recoveryInventoryPresent = hasRecoveryInventory({
    recoveryPosition,
  })
  const recoveryQuantity = recoveryPosition?.quantity ?? "missing"
  const gates = [
    ...createSellOrderEligibilityGates({
      partiallyFilledRecoveryBuyCount: partiallyFilledRecoveryBuyOrders.length,
      blockingActiveOrderCount: blockingActiveOrders.length,
      blockingOrderSides: [...new Set(blockingActiveOrders.map((order) => order.side))],
    }),
    ...createSellCycleEligibilityGates({ snapshot }),
    ...createSellRuntimeEligibilityGates({ snapshot }),
    createSellInventoryEligibilityGate({
      recoveryInventoryPresent,
      recoveryQuantity,
    }),
  ]
  const failedGates = gates.filter((gate) => !gate.passed)
  return {
    eligible: failedGates.length === 0,
    reasonCode: failedGates.length === 0
      ? "SELL_ELIGIBLE"
      : "SELL_ELIGIBILITY_GATES_NOT_MET",
    failedGates: failedGates.map(({ code }) => code),
    failedGateDetails: failedGates,
    reason: createSellEligibilityReason(failedGates),
  }
}
