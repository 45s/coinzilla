import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  parseLegacyPositionReducerStopArguments,
  runLegacyPositionReducerStopCommand,
} from "./legacy-position-reducer-stop.js"

// Explicit compatibility boundary for the historical Recovery Seller CLI path.
export {
  parseLegacyPositionReducerStopArguments,
  runLegacyPositionReducerStopCommand,
}
export const parseRecoverySellerStopArguments = parseLegacyPositionReducerStopArguments
export const runRecoverySellerStopCommand = runLegacyPositionReducerStopCommand

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await runLegacyPositionReducerStopCommand({
    scriptName: "recovery-seller-stop (compatibility alias)",
  })
}
