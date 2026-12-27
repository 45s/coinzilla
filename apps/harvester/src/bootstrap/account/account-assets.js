export function getConfiguredAccountAssetCodes({ marketMetadata }) {
  return [...new Set([...marketMetadata.values()].flatMap(({ market }) => [
    market.baseAsset.code,
    market.quoteAsset.code,
  ]))]
}
