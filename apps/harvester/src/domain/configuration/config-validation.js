import { ensure } from "@coinzilla/utils"
import { ConfigValidationError } from "./config-validation-error.js"

export const isRecord = (value) => value !== null &&
  typeof value === "object" &&
  !Array.isArray(value)

export const fail = ({ path,
  expectation,
  cause,
}) => {
  throw new ConfigValidationError({
    path,
    expected: expectation,
    cause,
  })
}

export function requireRecord({ value,
  path }) {
  try {
    ensure.plainObject({ value,
      name: path })
  } catch {
    fail({ path,
      expectation: "an object" })
  }
}

export function requireBoolean({ value,
  path }) {
  if (typeof value !== "boolean") {
    fail({ path,
      expectation: "a boolean" })
  }
}

export function requireNumber({
  value,
  path,
  min = -Infinity,
  exclusiveMin = false,
  max = Infinity,
  exclusiveMax = false,
}) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    fail({ path,
      expectation: "a finite number" })
  }
  const validMinimum = exclusiveMin ? value > min : value >= min
  if (!validMinimum) {
    fail({
      path,
      expectation: exclusiveMin
        ? `a finite number greater than ${min}`
        : `a finite number greater than or equal to ${min}`,
    })
  }
  const validMaximum = exclusiveMax ? value < max : value <= max
  if (!validMaximum) {
    fail({
      path,
      expectation: exclusiveMax
        ? `a finite number less than ${max}`
        : `a finite number less than or equal to ${max}`,
    })
  }
}

export function requirePrecision({ value,
  path }) {
  if (!Number.isInteger(value) || value < 0) {
    fail({ path,
      expectation: "a non-negative integer" })
  }
}
