import { describe, expect, it } from "vitest"
import { filterMarketSymbols, normalizeFavoriteSymbols, toggleFavoriteSymbol } from "./trading-market-selector"

describe("trading market selector", () => {
  it("filters only verified symbols case-insensitively without changing exchange identity", () => {
    expect(
      filterMarketSymbols(["BTCUSDT", "ETHUSDT", "1000PEPEUSDT"], "pepe"),
      "Search must return only verified catalog symbols that match case-insensitively.",
    ).toEqual(["1000PEPEUSDT"])
  })

  it("returns the verified catalog for an empty query", () => {
    expect(
      filterMarketSymbols(["BTCUSDT", "ETHUSDT"], " "),
      "An empty query must preserve the complete verified catalog.",
    ).toEqual(["BTCUSDT", "ETHUSDT"])
  })

  it("normalizes favorites, removes duplicates, and ignores malformed entries", () => {
    expect(
      normalizeFavoriteSymbols(["btcusdt", "BTCUSDT", "", 12, "ETHUSDT"]),
      "Favorite normalization must uppercase, deduplicate and reject malformed entries.",
    ).toEqual(["BTCUSDT", "ETHUSDT"])
  })

  it("toggles favorites without mutating the supplied collection", () => {
    const current = ["BTCUSDT"]
    expect(
      toggleFavoriteSymbol(current, "ETHUSDT"),
      "Adding a favorite must return a new collection without mutating the original.",
    ).toEqual(["BTCUSDT", "ETHUSDT"])
    expect(
      toggleFavoriteSymbol(current, "BTCUSDT"),
      "Selecting an existing favorite must remove it.",
    ).toEqual([])
    expect(
      current,
      "Favorite toggling must leave the original collection untouched.",
    ).toEqual(["BTCUSDT"])
  })
})
