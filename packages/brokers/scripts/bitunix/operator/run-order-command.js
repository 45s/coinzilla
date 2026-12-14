import { resolve } from "node:path"
import {
  createOneShotMarker,
  runGuardedHypeUsdtOrderAttempt,
} from "./place-order.js"
import { assertInteractiveTerminal } from "../helpers/validate-order-attempt.js"
import { askForTerminalConfirmation } from "../helpers/terminal-confirmation.js"
import { reportBitunixOperatorFailure } from "../helpers/operator-failure-report.js"
import { createOperatorBroker } from "../helpers/create-operator-broker.js"
import {
  parseApiCredentials,
  redactApiSecrets,
} from "../helpers/api-credentials.js"

export function askForOrderConfirmation({ order, stdin, stdout }) {
  return askForTerminalConfirmation({
    question: `Press ENTER to submit this LIVE ${order.side} ${order.type} ${order.symbol} order (${order.quantity} HYPE at ${order.price} USDT; ${order.notional} USDT notional), or type anything to decline: `,
    isApproved: (answer) => answer === "",
    stdin,
    stdout,
  })
}

/**
 * Execute the existing fixed HYPEUSDT operator workflow through the public Broker facade.
 *
 * @param {{env: NodeJS.ProcessEnv, brokersRoot: string, stdin?: NodeJS.ReadStream, stdout?: NodeJS.WriteStream}} input
 * @returns {Promise<object>} Broker result or explicit NOT_SENT decline result.
 */
export async function runOperatorOrderCommand({
  env,
  brokersRoot,
  stdin = process.stdin,
  stdout = process.stdout,
} = {}) {
  assertInteractiveTerminal({
    stdin,
    stdout,
  })
  const credentials = parseApiCredentials({ env })
  stdout.write(
    "WARNING: this command can submit one real Bitunix Spot LIVE order. Review every preflight value before pressing ENTER.\n",
  )
  const readBroker = createOperatorBroker({
    credentials,
    allowLiveOrderMutations: false,
  })
  return runGuardedHypeUsdtOrderAttempt({
    readBroker,
    createOrderBroker: () => createOperatorBroker({
      credentials,
      allowLiveOrderMutations: true,
    }),
    confirm: ({ order }) => askForOrderConfirmation({
      order,
      stdin,
      stdout,
    }),
    createMarker: ({ preflight }) => createOneShotMarker({
      markerPath: resolve(brokersRoot, ".diagnostics/bitunix-hypeusdt-buy-limit-attempt.json"),
      preflight,
    }),
    writeLine: (message) => stdout.write(`${redactApiSecrets({
      message,
      secrets: [credentials.apiKey, credentials.apiSecret],
    })}\\n`),
  })
}

/**
 * Print a credential-redacted local operator failure without a raw stack trace.
 *
 * @param {{error: unknown, env: NodeJS.ProcessEnv, stderr?: NodeJS.WriteStream}} input
 */
export function reportOperatorFailure(options = {}) {
  reportBitunixOperatorFailure({
    ...options,
    label: "Bitunix operator order attempt stopped",
    safetyInstruction: "If the one-shot marker exists or dispatch may have started, do not rerun; reconcile manually first.",
  })
}
