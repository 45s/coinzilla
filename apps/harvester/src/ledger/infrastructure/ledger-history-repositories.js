import { createLedgerPositionRepository } from "./ledger-position-repository.js"
import { createOrderHistoryRepository } from "./ledger-order-history-repository.js"
import { createHistoryCursorRepository } from "./ledger-history-cursor-repository.js"

export function createLedgerHistoryRepositories({ database } = {}) {
  for (const method of ["create", "readOne", "readMany", "update", "delete"]) {
    if (typeof database?.[method] !== "function") {
      throw new TypeError("Ledger history repositories require provider-neutral database CRUD")
    }
  }
  return Object.freeze({
    positionRepository: createLedgerPositionRepository({ database }),
    orderRepository: createOrderHistoryRepository({ database }),
    cursorRepository: createHistoryCursorRepository({ database }),
  })
}
