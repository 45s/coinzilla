export function filterMarketSymbols(symbols: readonly string[], query: string): readonly string[] {
  const normalizedQuery = query.trim().toUpperCase()
  return normalizedQuery ? symbols.filter((symbol) => symbol.toUpperCase().includes(normalizedQuery)) : [...symbols]
}

export function normalizeFavoriteSymbols(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return []
  const normalized = value.flatMap((entry) => {
    if (typeof entry !== "string") return []
    const symbol = entry.trim().toUpperCase()
    return symbol ? [symbol] : []
  })
  return [...new Set(normalized)]
}

export function toggleFavoriteSymbol(favorites: readonly string[], symbol: string): readonly string[] {
  const normalized = symbol.trim().toUpperCase()
  if (!normalized) return [...favorites]
  return favorites.includes(normalized) ? favorites.filter((favorite) => favorite !== normalized) : [...favorites, normalized]
}
