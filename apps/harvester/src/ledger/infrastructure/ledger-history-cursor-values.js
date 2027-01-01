import { requireString } from "./ledger-history-identity.js"

export function normalizeCursor({ value, field } = {}) {
  if (value === null || value === undefined) {
    return null
  }
  const cursor = requireString({
    value: String(value),
    field,
  })
  if (!/^\d+$/.test(cursor)) {
    throw new TypeError("Ledger history cursor must contain only decimal digits")
  }
  return cursor
}
