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
    return {
      ok: false,
      error: invalidPage("The exchange returned an invalid reconciliation page."),
    }
  }
  return { ok: true, items }
}

function readReportedTotal(result, previousTotal) {
  const { total } = result.data ?? {}
  if (!Number.isSafeInteger(total) || total < 0) {
    return {
      ok: false,
      error: invalidPage("The exchange returned an invalid reconciliation total."),
    }
  }
  if (previousTotal !== undefined && previousTotal !== total) {
    return {
      ok: false,
      error: invalidPage("The pending-order total changed during reconciliation."),
    }
  }
  return { ok: true, total }
}

async function readPage({ fetchPage, skip, readItems }) {
  const result = await fetchPage({ limit: PAGE_SIZE, skip })
  if (result?.ok !== true) {
    return { ok: false, error: result }
  }
  const validated = validateItems(result, readItems)
  return validated.ok
    ? { ...validated, result }
    : validated
}

async function readPagesWithTotal({ fetchPage, readItems }) {
  const items = []
  let skip = 0
  let total
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const pageResult = await readPage({ fetchPage, skip, readItems })
    if (!pageResult.ok) {
      return pageResult.error
    }
    const reported = readReportedTotal(pageResult.result, total)
    if (!reported.ok) {
      return reported.error
    }
    total = reported.total
    items.push(...pageResult.items)
    if (items.length === total) {
      return { ok: true, data: items }
    }
    if (pageResult.items.length === 0 || items.length > total) {
      return invalidPage("Reconciliation ended before all reported items were read.")
    }
    skip += pageResult.items.length
  }
  return invalidPage("Reconciliation exceeded its bounded page limit.")
}

async function readPagesUntilShort({ fetchPage, readItems }) {
  const items = []
  let skip = 0
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const pageResult = await readPage({ fetchPage, skip, readItems })
    if (!pageResult.ok) {
      return pageResult.error
    }
    items.push(...pageResult.items)
    if (pageResult.items.length < PAGE_SIZE) {
      return { ok: true, data: items }
    }
    skip += pageResult.items.length
  }
  return invalidPage("Reconciliation exceeded its bounded page limit.")
}

export function readBitunixPendingOrders({ broker }) {
  return readPagesWithTotal({
    fetchPage: query => broker.getFuturesPendingOrders(query),
    readItems: result => result.data?.orders,
  })
}

export function readBitunixPendingConditionalOrders({ broker }) {
  return readPagesUntilShort({
    fetchPage: query => broker.getFuturesPendingTpSlOrders(query),
    readItems: result => result.data,
  })
}
