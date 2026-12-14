import { resolve } from "node:path"
import {
  createCaptureRestClientFactory,
  createProbeMarker,
  runBitunixOrderProbeAttempt,
} from "./order-probe-attempt.js"
import { assertInteractiveTerminal } from "../helpers/validate-order-attempt.js"
import { askForTerminalConfirmation } from "../helpers/terminal-confirmation.js"
import { reportBitunixOperatorFailure } from "../helpers/operator-failure-report.js"
import { createOperatorBroker } from "../helpers/create-operator-broker.js"
import {
  parseApiCredentials,
  redactApiSecrets,
} from "../helpers/api-credentials.js"
import { getBitunixOrderProbe } from "./order-probe-matrix.js"
import { assertBitunixOrderProbeMatrixCanContinue } from "./order-probe-matrix-guard.js"

function askForOrderProbeConfirmation({ preflight, stdin, stdout }) {
  const { probe } = preflight
  const fundedBuy = probe.spendingAmount !== undefined
  const unknownSellBalance = probe.side === "SELL"
    && probe.type === "LIMIT"
    && preflight.baseBalanceUnreported === true
  let question
  if (fundedBuy) {
    question = "Submit LIVE order? [y/N]: "
  } else if (unknownSellBalance) {
    question = `HYPE balance was not returned. Type "I ACCEPT UNKNOWN HYPE BALANCE" to submit this LIVE SELL probe "${probe.id}", or anything else to decline: `
  } else {
    question = `Press ENTER to submit this LIVE ${probe.side} ${probe.type} HYPEUSDT probe "${probe.id}", or type anything to decline: `
  }
  const isApproved = (answer) => {
    if (fundedBuy) {
      return answer.trim().toLowerCase() === "y"
    }
    if (unknownSellBalance) {
      return answer === "I ACCEPT UNKNOWN HYPE BALANCE"
    }
    return answer === ""
  }
  return askForTerminalConfirmation({
    question,
    isApproved,
    stdin,
    stdout,
  })
}

/**
 * Run one selected, human-confirmed Bitunix Spot LIVE order probe.
 *
 * @param {{env: NodeJS.ProcessEnv, brokersRoot: string, probeId: string, stdin?: NodeJS.ReadStream, stdout?: NodeJS.WriteStream}} input
 * @returns {Promise<object>} Broker result or explicit NOT_SENT decline result.
 */
export async function runOperatorOrderProbeCommand({
  env,
  brokersRoot,
  probeId,
  stdin = process.stdin,
  stdout = process.stdout,
} = {}) {
  assertInteractiveTerminal({
    stdin,
    stdout,
  })
  const probe = getBitunixOrderProbe({
    probeId,
  })
  const credentials = parseApiCredentials({
    env,
  })
  const secrets = [credentials.apiKey, credentials.apiSecret]
  const capture = {}
  if (probe.spendingAmount === undefined) {
    stdout.write(
      "WARNING: this command can submit one real Bitunix Spot LIVE order. Each probe is a separate one-shot operation.\n",
    )
  }
  return runBitunixOrderProbeAttempt({
    probeId,
    readBroker: createOperatorBroker({
      credentials,
      allowLiveOrderMutations: false,
    }),
    createOrderBroker: () => createOperatorBroker({
      credentials,
      allowLiveOrderMutations: true,
      dependencies: {
        restClientFactory: createCaptureRestClientFactory({
          capture,
        }),
      },
    }),
    confirm: ({ preflight }) => askForOrderProbeConfirmation({
      preflight,
      stdin,
      stdout,
    }),
    createMarker: ({ preflight }) => createProbeMarker({
      markerPath: resolve(brokersRoot, `.diagnostics/bitunix-order-probe-${probe.id}.json`),
      preflight,
    }),
    assertMatrixCanContinue: ({ probeId: selectedProbeId }) => assertBitunixOrderProbeMatrixCanContinue({
      diagnosticsDirectory: resolve(brokersRoot, ".diagnostics"),
      probeId: selectedProbeId,
    }),
    writeLine: (message) => stdout.write(`${redactApiSecrets({
      message,
      secrets,
    })}\n`),
    capture,
    secrets,
  })
}

/**
 * Print a credential-redacted failure without exposing a raw stack trace.
 *
 * @param {{error: unknown, env: NodeJS.ProcessEnv, stderr?: NodeJS.WriteStream}} input
 */
export function reportOrderProbeFailure(options = {}) {
  reportBitunixOperatorFailure({
    ...options,
    label: "Bitunix order probe stopped",
    safetyInstruction: "If the probe marker exists or dispatch may have started, do not rerun this probe. Inspect its local marker and investigate before another order attempt.",
  })
}
