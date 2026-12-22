import { addDecimal, assertDecimalString } from "@coinzilla/utils"

export function addAmount(amounts, asset, amount) {
  const current = amounts.get(asset) ?? "0"
  amounts.set(asset, addDecimal({
    left: current,
    right: amount,
  }))
}

export function requireAmount({ value, field } = {}) {
  return assertDecimalString({
    value,
    field,
  })
}
