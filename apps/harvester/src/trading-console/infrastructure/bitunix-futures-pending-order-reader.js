const PAGE_SIZE = 100
const MAX_PAGES = 100

function invalidPage(message) {
  return {
    ok: false,
    errors: [{ code: "BITUNIX_FUTURES_RECONCILIATION_PAGE_INVALID", message }],
  }
}

async function readPages({ readPage, readItems, expectedTotal }) {
  const items = []
  let skip = 0
  let total
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await readPage({ limit: PAGE_SIZE, skip })
    if (result?.ok !== true) return result
    const pageItems = readItems(result)
    if (!Array.isArray(pageItems) || pageItems.length > PAGE_SIZE) {
      return invalidPage("The exchange returned an invalid reconciliation page.")
    }
    if (expectedTotal) {
      if (!Number.isSafeInteger(result.data?.total) || result.data.total < 0) {
        return invalidPage("The exchange returned an invalid reconciliation total.")
      }
      if (total === undefined) total = result.data.total
      if (total !== result.data.total) {
        return invalidPage("The pending-order total changed during reconciliation.")
      }
    }
    items.push(...pageItems)
    if (expectedTotal) {
      if (items.length > total) return invalidPage("Reconciliation pages exceeded the reported total.")
      if (items.length === total) return { ok: true, data: items }
      if (pageItems.length === 0) return invalidPage("Reconciliation ended before all reported items were read.")
    } else if (pageItems.length < PAGE_SIZE) {
      return { ok: true, data: items }
    }
    skip += pageItems.length
  }
  return invalidPage("Reconciliation exceeded its bounded page limit.")
}

export function readBitunixPendingOrders({ broker }) {
  return readPages({
    readPage: query => broker.getFuturesPendingOrders(query),
    readItems: result => result.data?.orders,
    expectedTotal: true,
  })
}

export function readBitunixPendingConditionalOrders({ broker }) {
  return readPages({
    readPage: query => broker.getFuturesPendingTpSlOrders(query),
    readItems: result => result.data,
    expectedTotal: false,
  })
}
