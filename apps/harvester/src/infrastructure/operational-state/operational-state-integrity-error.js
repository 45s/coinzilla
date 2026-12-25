import { ensure, SystemCustomError } from "@coinzilla/utils"

/**
 * Failure raised when durable Operational State records violate the canonical
 * integrity, ownership, ordering or projection contract.
 */
export class OperationalStateIntegrityError extends SystemCustomError {
  constructor({ code, message, context = {}, cause } = {}) {
    ensure.nonEmptyString({ value: code, name: "code" })
    ensure.nonEmptyString({ value: message, name: "message" })
    ensure.plainObject({ value: context, name: "context" })
    super(message, {
      code,
      context,
      ...(cause === undefined ? {} : { cause }),
    })
    this.name = "OperationalStateIntegrityError"
  }
}

export function createOperationalStateIntegrityError({ code, message, context = {}, cause } = {}) {
  return new OperationalStateIntegrityError({
    code,
    message,
    context,
    ...(cause === undefined ? {} : { cause }),
  })
}
