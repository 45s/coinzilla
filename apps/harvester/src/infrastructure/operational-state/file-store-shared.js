import { SystemCustomError } from "@coinzilla/utils"

export const FACTS_FILE_NAME = "facts.jsonl"
export const MANIFEST_FILE_NAME = "manifest.jsonl"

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

export function createOperationalStateStoreError(message, code, cause) {
  return new OperationalStateStoreError({
    message,
    code,
    ...(cause === undefined ? {} : { cause }),
  })
}
