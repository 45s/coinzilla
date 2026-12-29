import { failedRead } from "./trading-console-result-boundary.js"

const RECONCILIATION_PAGE_SIZE = 100
const MAX_RECONCILIATION_PAGES = 100

export async function readAllPendingOrders(broker) {
  const orders = []
  let expectedTotal
  let skip = 0
  for (let page = 0; page < MAX_RECONCILIATION_PAGES; page += 1) {
    const result = await broker.getFuturesPendingOrders({
      limit: RECONCILIATION_PAGE_SIZE,
      skip,
    })
    if (result?.ok !== true) {
      return result
    }
    const pageData = result.data
    if (!Array.isArray(pageData?.orders)
      || !Number.isSafeInteger(pageData.total)
      || pageData.total < 0
      || pageData.orders.length > RECONCILIATION_PAGE_SIZE) {
      return failedRead("Bitunix Futures pending-order reconciliation returned an invalid page.")
    }
    if (expectedTotal === undefined) {
      expectedTotal = pageData.total
    } else if (pageData.total !== expectedTotal) {
      return failedRead("Bitunix Futures pending-order count changed during account reconciliation.")
    }
    orders.push(...pageData.orders)
    if (orders.length > expectedTotal) {
      return failedRead("Bitunix Futures pending-order pages exceeded the reported account total.")
    }
    if (orders.length === expectedTotal) {
      return {
        ok: true,
        data: orders,
      }
    }
    if (pageData.orders.length === 0) {
      return failedRead("Bitunix Futures pending-order pages ended before the reported account total.")
    }
    skip += pageData.orders.length
  }
  return failedRead("Bitunix Futures pending-order reconciliation exceeded its bounded page limit.")
}

export async function readAllPendingTpSlOrders(broker) {
  const orders = []
  let skip = 0
  for (let page = 0; page < MAX_RECONCILIATION_PAGES; page += 1) {
    const result = await broker.getFuturesPendingTpSlOrders({
      limit: RECONCILIATION_PAGE_SIZE,
      skip,
    })
    if (result?.ok !== true) {
      return result
    }
    if (!Array.isArray(result.data) || result.data.length > RECONCILIATION_PAGE_SIZE) {
      return failedRead("Bitunix Futures pending TP/SL reconciliation returned an invalid page.")
    }
    orders.push(...result.data)
    if (result.data.length < RECONCILIATION_PAGE_SIZE) {
      return {
        ok: true,
        data: orders,
      }
    }
    skip += result.data.length
  }
  return failedRead("Bitunix Futures pending TP/SL reconciliation exceeded its bounded page limit.")
}