import { compareDecimal, subtractDecimal } from "@coinzilla/utils"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { RecoveryLedger } from "../domain/recovery-ledger.js"
import { updateTradingAccounting } from "./update-trading-accounting.js"

export function replayConservativeFill({ item, fill, sequence, market, state }) {
  const recoveryLedger = state.recoveryLedgers.get(market.id) ?? RecoveryLedger.empty({
    market,
  })
  const result = updateTradingAccounting({
    portfolio: state.portfolio,
    recoveryLedger,
    fill,
  })
  if (!result.ok) {
    throw result.errors?.[0] ?? new Error(`Unable to replay recovered fill ${fill.id}`)
  }
  state.portfolio = result.data.portfolio
  state.recoveryLedgers.set(market.id, result.data.recoveryLedger)
  if (fill.side === "BUY") {
    state.trailingBuySequenceBySymbol.set(item.symbol, sequence)
  }
}

export function replayConservativeRecoveryCycle({ item, sequence, market, state }) {
  if (item.marketId !== market.id) {
    throw new Error(
      `Recovery-cycle market identity conflicts with canonical exchange metadata for ${item.symbol}`,
    )
  }
  const recoveryLedger = state.recoveryLedgers.get(market.id)
  const position = state.portfolio.getPosition({
    marketId: market.id,
    strategyId: StrategyId.COIN_GRABBER,
  })
  if (!recoveryLedger || !position) {
    throw new Error(
      `Recovery-cycle completion has no replayed Position and RecoveryLedger for ${item.symbol}`,
    )
  }
  const realizedNetProfit = subtractDecimal({
    left: recoveryLedger.netSellProceeds,
    right: position.spent.amount,
  })
  if (compareDecimal({
    left: realizedNetProfit,
    right: item.realizedNetProfit,
  }) !== 0) {
    throw new Error(
      `Recovery-cycle realized profit conflicts with replayed fills for ${item.symbol}`,
    )
  }
  if (compareDecimal({
    left: position.baseQuantity.amount,
    right: item.freeQuantity,
  }) !== 0) {
    throw new Error(
      `Recovery-cycle completion must allocate all replayed active inventory (keepQuantity plus validated dust) for ${item.symbol}`,
    )
  }
  let nextPortfolio = state.portfolio
  if (compareDecimal({
    left: item.freeQuantity,
    right: "0",
  }) > 0) {
    nextPortfolio = nextPortfolio.allocateFreeQuantity({
      marketId: market.id,
      strategyId: StrategyId.COIN_GRABBER,
      quantity: item.freeQuantity,
    })
  }
  nextPortfolio = nextPortfolio.resetRecoveryBasis({
    marketId: market.id,
    strategyId: StrategyId.COIN_GRABBER,
  })
  const resetLedger = recoveryLedger.resetCycle({
    minProfit: item.minProfit,
    spent: position.spent,
  })
  state.portfolio = nextPortfolio
  state.recoveryLedgers.set(market.id, resetLedger)
  state.completedOrderClientIds.add(item.completedOrderClientId)
  state.completedCycleSequenceBySymbol.set(item.symbol, sequence)
}

export function createConservativeTrailingBuySymbols({
  completedCycleSequenceBySymbol,
  trailingBuySequenceBySymbol,
}) {
  const trailingBuySymbols = new Set()
  for (const [symbol, cycleSequence] of completedCycleSequenceBySymbol) {
    if ((trailingBuySequenceBySymbol.get(symbol) ?? -1) < cycleSequence) {
      trailingBuySymbols.add(symbol)
    }
  }
  return trailingBuySymbols
}
