const PAGE_SIZE = 100
const MAX_PAGES = 100

function invalidPage(message) {
  return {
    ok: false,
    errors: [{
      code: "BITUNIX_FUTURES_RECONCILIATION_PAGE_INVALID",
      message,
    }],
  }
}

function validateItems(result, readItems) {
  const items = readItems(result)
  if (!Array.isArray(items) || items.length > PAGE_SIZE) {
    return { ok: false, error: invalidPage("The exchange returned an invalid reconciliation page.") }
  }
  return { ok: true, items }
}

function readReportedTotal(result, previousTotal) {
  const { total } = result.data ?? {}
  if (!Number.isSafeInteger(total) || total < 0) {
    return { ok: false, error: invalidPage("The exchange returned an invalid reconciliation total.") }
  }
  if (previousTotal !== undefined && previousTotal !== total) {
    return { ok: false, error: invalidPage("The pending-order total changed during reconciliation.") }
  }
  return { ok: true, total }
}

function validateReportedProgress({ items, total, pageItems }) {
  if (items.length > total) {
    return invalidPage("Reconciliation pages exceeded the reported total.")
  }
  if (pageItems.length === 0) {
    return invalidPage("Reconciliation ended before all reported items were read.")
  }
  return null
}

async function readPages({ readPage, readItems, expectedTotal }) {
  const items = []
  let skip = 0
  let total
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await readPage({ limit: PAGE_SIZE, skip })
    if (result?.ok !== true) {
      return result
    }
    const validated = validateItems(result, readItems)
    if (!validated.ok) {
      return validated.error
    }
    const pageItems = validated.items
    if (expectedTotal) {
      const reported = readReportedTotal(result, total)
      if (!reported.ok) {
        return reported.error
      }
      total = reported.total
    }
    items.push(...pageItems)
    if (expectedTotal) {
      if (items.length === total) {
        return { ok: true, data: items }
      }
      const progressError = validateReportedProgress({ items, total, pageItems })
      if (progressError) {
        return progressError
      }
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
