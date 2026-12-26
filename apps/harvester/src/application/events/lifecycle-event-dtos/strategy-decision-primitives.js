import { requireString, BEARER_TOKEN, URL_CREDENTIALS } from "./validation-primitives.js"
export const DECISION_SECRET_ASSIGNMENT = /\b(api[\s_-]?key|api[\s_-]?secret|client[\s_-]?secret|access[\s_-]?token|secret|token|password|signature|cookie|credential|bearer)\b(\s*[:=]\s*|\s+is\s+)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi

export const DECISION_AUTHORIZATION_ASSIGNMENT = /\bauthorization\b\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi


export const requireDecisionExplanation = ({ value, field }) => {
  const explanation = requireString({
    value,
    field,
  })
  return explanation
    .replace(/[\r\n]+/g, " ")
    .replace(DECISION_SECRET_ASSIGNMENT, "$1$2[REDACTED]")
    .replace(DECISION_AUTHORIZATION_ASSIGNMENT, "$1[REDACTED]")
    .replace(BEARER_TOKEN, "Bearer [REDACTED]")
    .replace(URL_CREDENTIALS, "$1[REDACTED]@")
    .slice(0, 512)
}


export const requireReasonCode = ({ value, field }) => {
  const code = requireString({
    value,
    field,
  })
  if (!/^[A-Z0-9_]{1,80}$/.test(code)) {
    throw new TypeError(`${field} must be a stable uppercase reason code`)
  }
  return code
}
