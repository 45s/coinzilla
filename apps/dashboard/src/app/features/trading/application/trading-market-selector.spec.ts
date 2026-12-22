import { describe, expect, it } from "vitest"
import { filterMarketSymbols, normalizeFavoriteSymbols, toggleFavoriteSymbol } from "./trading-market-selector"

describe("trading market selector", () => {
  it("filters only verified symbols case-insensitively without changing exchange identity", () => {
    expect(filterMarketSymbols(["BTCUSDT", "ETHUSDT", "1000PEPEUSDT"], "pepe")).toEqual(["1000PEPEUSDT"], "Search must return only verified catalog symbols that match case-insensitively.")
  })
  it("returns the verified catalog for an empty query", () => {
    expect(filterMarketSymbols(["BTCUSDT", "ETHUSDT"], " ")).toEqual(["BTCUSDT", "ETHUSDT"], "An empty query must preserve the complete verified catalog.")
  })
  it("normalizes favorites, removes duplicates, and ignores malformed entries", () => {
    expect(normalizeFavoriteSymbols(["btcusdt", "BTCUSDT", "", 12, "ETHUSDT"])).toEqual(["BTCUSDT", "ETHUSDT"], "Favorite normalization must uppercase, deduplicate and reject malformed entries.")
  })
  it("toggles favorites without mutating the supplied collection", () => {
    const current = ["BTCUSDT"]
    expect(toggleFavoriteSymbol(current, "ETHUSDT")).toEqual(["BTCUSDT", "ETHUSDT"], "Adding a favorite must return a new collection without mutating the original.")
    expect(toggleFavoriteSymbol(current, "BTCUSDT")).toEqual([], "Selecting an existing favorite must remove it.")
    expect(current, "Favorite toggling must leave the original collection untouched.").toEqual(["BTCUSDT"])
  })
})
