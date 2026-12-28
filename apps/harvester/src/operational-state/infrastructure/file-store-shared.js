import { SystemCustomError } from "@coinzilla/utils"

export const FACTS_FILE_NAME = "facts.jsonl"
export const MANIFEST_FILE_NAME = "manifest.jsonl"
export const supportsPosixModeBits = process.platform !== "win32"

export async function syncOperationalStateDirectory({
  store,
  directory,
  supportsPosixModeBits: shouldSyncDirectory = supportsPosixModeBits,
}) {
  if (!shouldSyncDirectory) {
    return
  }
  const handle = await store.fileSystem.open(directory, "r")
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

export class OperationalStateStoreError extends SystemCustomError {
  constructor({ message, code, context = {}, cause } = {}) {
    super(message, {
      code: typeof code === "string" && code.trim()
        ? code
        : "OPERATIONAL_STATE_STORE_FAILED",
      context,
      ...(cause === undefined ? {} : { cause }),
    })
    this.name = "OperationalStateStoreError"
  }
}

export function createOperationalStateStoreError({ message, code, cause } = {}) {
  return new OperationalStateStoreError({
    message,
    code,
    ...(cause === undefined ? {} : { cause }),
  })
}
