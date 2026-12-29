function createStoreOperationFailure({ storeName, operation, cause } = {}) {
  const error = new Error(
    `Ledger store ${storeName} failed ${operation}`,
    { cause },
  )
  error.name = "LedgerStoreOperationError"
  error.code = "LEDGER_STORE_OPERATION_FAILED"
  error.storeName = storeName
  error.operation = operation
  return error
}

function createStoreWriteError({ errors, operation } = {}) {
  const failures = Array.isArray(errors) ? errors : []
  const error = new Error(
    `Ledger ${operation} did not persist to every available store`,
    { cause: failures[0] },
  )
  error.name = "LedgerStoreWriteError"
  error.code = "LEDGER_DUAL_STORE_PERSISTENCE_FAILED"
  error.operation = operation
  error.errors = Object.freeze([...failures])
  error.storeFailures = Object.freeze(failures.map((failure) => Object.freeze({
    storeName: failure.storeName,
    operation: failure.operation,
    errorName: failure.cause?.name ?? failure.name,
    errorCode: failure.cause?.code ?? failure.code ?? null,
    message: failure.cause?.message ?? failure.message,
  })))
  return error
}

/**
 * Apply one persistence operation to every configured store and retain exact
 * store/operation/cause diagnostics when any peer fails.
 */
async function writeToStore({ store, operation, input } = {}) {
  const repository = store?.repository ?? store
  const storeName = store?.name ?? repository?.name ?? "unknown"
  try {
    const writer = repository?.[operation]
    if (typeof writer !== "function") {
      throw new TypeError(`Ledger store ${storeName} does not implement ${operation}`)
    }
    return await writer.call(repository, input)
  } catch (cause) {
    throw createStoreOperationFailure({
      storeName,
      operation,
      cause,
    })
  }
}

export async function writeToAllStores({ stores, operation, input } = {}) {
  const results = await Promise.allSettled(stores.map((store) =>
    writeToStore({
      store,
      operation,
      input,
    })))
  const errors = results
    .filter((result) => result.status === "rejected")
    .map((result) => result.reason)
  if (errors.length > 0) {
    throw createStoreWriteError({
      errors,
      operation,
    })
  }
  return results.map((result) => result.value)
}
