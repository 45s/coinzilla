import process from "node:process"
import { redactApiSecrets } from "../helpers/api-credentials.js"

/**
 * Print a credential-redacted operator failure and its structured diagnostics.
 *
 * @param {{error: unknown, env: NodeJS.ProcessEnv, stderr?: NodeJS.WriteStream, label: string, safetyInstruction: string}} options
 */
export function reportBitunixOperatorFailure({
  error,
  env,
  stderr = process.stderr,
  label,
  safetyInstruction,
} = {}) {
  const secrets = [
    env.BITUNIX_API_KEY,
    env.BITUNIX_API_SECRET,
  ]
  const message = redactApiSecrets({
    message: error?.message ?? error,
    secrets,
  })
  stderr.write(`${label}: ${message}\\n`)
  for (const [fieldLabel, value] of [
    ["Broker error code", error?.code],
    ["Bitunix exchange code", error?.exchangeCode],
    ["HTTP status", error?.status],
    ["Error kind", error?.kind],
  ]) {
    if (value !== undefined && value !== null) {
      stderr.write(`${fieldLabel}: ${redactApiSecrets({
        message: String(value),
        secrets,
      })}\\n`)
    }
  }
  stderr.write(`${safetyInstruction}\\n`)
}
