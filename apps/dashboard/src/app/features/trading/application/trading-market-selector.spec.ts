import { describe, expect, it } from "vitest"
import { filterMarketSymbols, normalizeFavoriteSymbols, toggleFavoriteSymbol } from "./trading-market-selector"

describe("trading market selector", () => {
  it("filters only verified symbols case-insensitively without changing exchange identity", () => {
    expect(filterMarketSymbols(["BTCUSDT", "ETHUSDT", "1000PEPEUSDT"], "pepe")).toEqual(["1000PEPEUSDT"])
  })
  it("returns the verified catalog for an empty query", () => {
    expect(filterMarketSymbols(["BTCUSDT", "ETHUSDT"], " ")).toEqual(["BTCUSDT", "ETHUSDT"])
  })
  it("normalizes favorites, removes duplicates, and ignores malformed entries", () => {
    expect(normalizeFavoriteSymbols(["btcusdt", "BTCUSDT", "", 12, "ETHUSDT"])).toEqual(["BTCUSDT", "ETHUSDT"])
  })
  it("toggles favorites without mutating the supplied collection", () => {
    const current = ["BTCUSDT"]
    expect(toggleFavoriteSymbol(current, "ETHUSDT")).toEqual(["BTCUSDT", "ETHUSDT"])
    expect(toggleFavoriteSymbol(current, "BTCUSDT")).toEqual([])
    expect(current).toEqual(["BTCUSDT"])
  })
})
