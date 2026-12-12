import { addDecimal, assertDecimalString, compareDecimal, subtractDecimal } from "@coinzilla/utils"
import { Fill, Market, Money, Quantity } from "@coinzilla/entities"
import { calculatePositionFill, calculatePositionSellAllocation } from "./position-accounting.js"
import { normalizeStrategyId } from "../../shared/domain/strategy-ids.js"

function normalizePositionFreeBaseQuantity({ freeBaseQuantity, market } = {}) {
  const normalizedFreeBaseQuantity = freeBaseQuantity ?? new Quantity({
    amount: "0",
    asset: market.baseAsset,
  })
  if (
    !(normalizedFreeBaseQuantity instanceof Quantity) ||
    normalizedFreeBaseQuantity.asset.id !== market.baseAsset.id
  ) {
    throw new TypeError("Position.freeBaseQuantity must use the market base Asset")
  }
  return normalizedFreeBaseQuantity
}

function normalizePositionSpent({ spent, market } = {}) {
  const normalizedSpent = spent ?? new Money({
    amount: "0",
    asset: market.quoteAsset,
  })
  if (!(normalizedSpent instanceof Money) || normalizedSpent.asset.id !== market.quoteAsset.id) {
    throw new TypeError("Position.spent must use the market quote Asset")
  }
  if (normalizedSpent.amount.startsWith("-")) {
    throw new RangeError("Position.spent must be non-negative")
  }
  return normalizedSpent
}

function validatePositionConstructorInput({
  positionId,
  strategyId,
  market,
  baseQuantity,
  freeBaseQuantity,
  quoteNetCashFlow,
  spent,
} = {}) {
  if (!(market instanceof Market)) {
    throw new TypeError("Position.market must be a canonical Market")
  }
  const normalizedStrategyId = normalizeStrategyId({
    strategyId,
    errorMessage: "Position.strategyId must be a non-empty string",
  })
  if (typeof positionId !== "string" || !positionId.trim()) {
    throw new TypeError("Position.positionId must be a non-empty string")
  }
  if (!(baseQuantity instanceof Quantity) || baseQuantity.asset.id !== market.baseAsset.id) {
    throw new TypeError("Position.baseQuantity must use the market base Asset")
  }
  const normalizedFreeBaseQuantity = normalizePositionFreeBaseQuantity({
    freeBaseQuantity,
    market,
  })
  if (!(quoteNetCashFlow instanceof Money) || quoteNetCashFlow.asset.id !== market.quoteAsset.id) {
    throw new TypeError("Position.quoteNetCashFlow must use the market quote Asset")
  }
  const normalizedSpent = normalizePositionSpent({
    spent,
    market,
  })

  return {
    normalizedStrategyId,
    normalizedFreeBaseQuantity,
    normalizedSpent,
  }
}

export function createPositionId({ marketId, strategyId } = {}) {
  if (typeof marketId !== "string" || !marketId.trim()) {
    throw new TypeError("createPositionId requires a non-empty marketId")
  }
  const normalizedStrategyId = normalizeStrategyId({
    strategyId,
    errorMessage: "createPositionId requires a non-empty strategyId",
  })
  return JSON.stringify([marketId.trim(), normalizedStrategyId])
}

export class Position {
  #positionId
  #strategyId
  #market
  #baseQuantity
  #freeBaseQuantity
  #quoteNetCashFlow
  #spent

  constructor({
    positionId,
    strategyId,
    market,
    baseQuantity,
    freeBaseQuantity,
    quoteNetCashFlow,
    spent,
  } = {}) {
    const {
      normalizedStrategyId,
      normalizedFreeBaseQuantity,
      normalizedSpent,
    } = validatePositionConstructorInput({
      positionId,
      strategyId,
      market,
      baseQuantity,
      freeBaseQuantity,
      quoteNetCashFlow,
      spent,
    })

    this.#positionId = positionId.trim()
    this.#strategyId = normalizedStrategyId
    this.#market = market
    this.#baseQuantity = baseQuantity
    this.#freeBaseQuantity = normalizedFreeBaseQuantity
    this.#quoteNetCashFlow = quoteNetCashFlow
    this.#spent = normalizedSpent
    Object.freeze(this)
  }

  get id() { return this.#positionId }
  get positionId() { return this.#positionId }
  get strategyId() { return this.#strategyId }
  get market() { return this.#market }
  get baseQuantity() { return this.#baseQuantity }
  get quantity() { return this.#baseQuantity }
  get spent() { return this.#spent }
  get freeBaseQuantity() { return this.#freeBaseQuantity }

  get totalBaseQuantity() {
    return new Quantity({
      amount: addDecimal({
        left: this.#baseQuantity.amount,
        right: this.#freeBaseQuantity.amount,
      }),
      asset: this.#market.baseAsset,
    })
  }

  get quoteNetCashFlow() { return this.#quoteNetCashFlow }

  applyFill({ fill } = {}) {
    if (!(fill instanceof Fill)) {
      throw new TypeError("Position.applyFill requires a canonical Fill")
    }
    if (fill.market.id !== this.#market.id) {
      throw new TypeError("Fill market does not match Position market")
    }

    const accounting = calculatePositionFill({
      market: this.#market,
      baseQuantity: this.#baseQuantity.amount,
      quoteNetCashFlow: this.#quoteNetCashFlow.amount,
      spent: this.#spent.amount,
      fill,
    })

    return new Position({
      positionId: this.#positionId,
      strategyId: this.#strategyId,
      market: this.#market,
      baseQuantity: new Quantity({
        amount: accounting.baseQuantity,
        asset: this.#market.baseAsset,
      }),
      freeBaseQuantity: this.#freeBaseQuantity,
      quoteNetCashFlow: new Money({
        amount: accounting.quoteNetCashFlow,
        asset: this.#market.quoteAsset,
      }),
      spent: new Money({
        amount: accounting.spent,
        asset: this.#market.quoteAsset,
      }),
    })
  }


  /**
   * Apply this Position's explicitly allocated share of one canonical SELL Fill.
   * The Portfolio records canonical Fill identity; this method updates only
   * the Position's recovery-side accounting and never creates a synthetic Fill.
   *
   * @param {object} input
   * @param {object} input.allocation Immutable SELL allocation side.
   * @returns {Position} New immutable Position snapshot.
   */
  applySellAllocation({ allocation } = {}) {
    const accounting = calculatePositionSellAllocation({
      market: this.#market,
      baseQuantity: this.#baseQuantity.amount,
      quoteNetCashFlow: this.#quoteNetCashFlow.amount,
      spent: this.#spent.amount,
      allocation,
    })
    return new Position({
      positionId: this.#positionId,
      strategyId: this.#strategyId,
      market: this.#market,
      baseQuantity: new Quantity({
        amount: accounting.baseQuantity,
        asset: this.#market.baseAsset,
      }),
      freeBaseQuantity: this.#freeBaseQuantity,
      quoteNetCashFlow: new Money({
        amount: accounting.quoteNetCashFlow,
        asset: this.#market.quoteAsset,
      }),
      spent: new Money({
        amount: accounting.spent,
        asset: this.#market.quoteAsset,
      }),
    })
  }

  allocateFreeQuantity({ quantity } = {}) {
    assertDecimalString({ value: quantity,
field: "quantity" })
    if (compareDecimal({ left: quantity,
right: "0" }) <= 0) {
      throw new RangeError("Free inventory allocation quantity must be greater than zero")
    }
    if (compareDecimal({ left: this.#baseQuantity.amount,
right: quantity }) < 0) {
      throw new RangeError("Free inventory allocation exceeds active strategy inventory")
    }

    return new Position({
      positionId: this.#positionId,
      strategyId: this.#strategyId,
      market: this.#market,
      baseQuantity: new Quantity({
        amount: subtractDecimal({
          left: this.#baseQuantity.amount,
          right: quantity,
        }),
        asset: this.#market.baseAsset,
      }),
      freeBaseQuantity: new Quantity({
        amount: addDecimal({
          left: this.#freeBaseQuantity.amount,
          right: quantity,
        }),
        asset: this.#market.baseAsset,
      }),
      quoteNetCashFlow: this.#quoteNetCashFlow,
      spent: this.#spent,
    })
  }

  resetRecoveryBasis() {
    return new Position({
      positionId: this.#positionId,
      strategyId: this.#strategyId,
      market: this.#market,
      baseQuantity: this.#baseQuantity,
      freeBaseQuantity: this.#freeBaseQuantity,
      quoteNetCashFlow: this.#quoteNetCashFlow,
      spent: new Money({
        amount: "0",
        asset: this.#market.quoteAsset,
      }),
    })
  }

  get value() {
    return Object.freeze({
      id: this.#positionId,
      positionId: this.#positionId,
      strategyId: this.#strategyId,
      market: this.#market.value,
      quantity: this.#baseQuantity.value,
      spent: this.#spent.value,
      baseQuantity: this.#baseQuantity.value,
      freeBaseQuantity: this.#freeBaseQuantity.value,
      totalBaseQuantity: this.totalBaseQuantity.value,
      quoteNetCashFlow: this.#quoteNetCashFlow.value,
    })
  }

  static empty({ market, strategyId, positionId } = {}) {
    if (!(market instanceof Market)) {
      throw new TypeError("Position.empty requires a canonical Market")
    }
    const normalizedStrategyId = normalizeStrategyId({
      strategyId,
      errorMessage: "Position.empty requires a non-empty strategyId",
    })
    return new Position({
      positionId: positionId ?? createPositionId({
        marketId: market.id,
        strategyId: normalizedStrategyId,
      }),
      strategyId: normalizedStrategyId,
      market,
      baseQuantity: new Quantity({ amount: "0",
asset: market.baseAsset }),
      freeBaseQuantity: new Quantity({ amount: "0",
asset: market.baseAsset }),
      quoteNetCashFlow: new Money({ amount: "0",
asset: market.quoteAsset }),
      spent: new Money({ amount: "0",
asset: market.quoteAsset }),
    })
  }
}
