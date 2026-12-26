import os from "node:os"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { defaultLogger } from "@coinzilla/utils"
import { printCliIdentity } from "../../../scripts/cli-identity.js"
import {
  authenticateLocalOperator,
  hasControlCharacters,
  isAuthenticatedLocalOperatorIdentity,
} from "../src/infrastructure/security/local-operator-identity.js"
import { createFileOperationalStateStore } from "../src/infrastructure/operational-state/create-file-store.js"
import { resolveOperationalStateDirectory } from "../src/infrastructure/operational-state/resolve-directory.js"
import { createLegacyPositionReducerStopWorkflow } from "../src/strategies/legacy-position-reducer/use-cases/create-stop-workflow.js"

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url))
const packageRoot = path.resolve(scriptDirectory, "..")
const repositoryRoot = path.resolve(packageRoot, "../..")
const DEFAULT_SCRIPT_NAME = "legacy-position-reducer:stop"

const VALUE_OPTIONS = Object.freeze({
  "--context": "contextPath",
  "--operator-id": "operatorId",
  "--action-id": "actionId",
  "--resolution-reason": "resolutionReason",
})

const HELP = [
  "Usage: node scripts/legacy-position-reducer-stop.js --context <evidence.json> --operator-id <local-user> --action-id <unique-id> --resolution-reason <text> --cause-fixed",
  "",
  "Offline-only durable Legacy Position Reducer STOP resolution.",
  "Use --version to print source identity without reading evidence or changing state.",
  "Does not query exchanges, restart processes, clear admission gates, or resume trading.",
].join("\n")

function validateCommandMetadata({ actionId, resolutionReason }) {
  const validActionId = typeof actionId === "string" &&
    /^[A-Za-z0-9][A-Za-z0-9._:@-]{7,127}$/.test(actionId)
  const validReason = typeof resolutionReason === "string" &&
    resolutionReason.trim() === resolutionReason &&
    resolutionReason.length >= 8 &&
    resolutionReason.length <= 512 &&
    !hasControlCharacters(resolutionReason)
  if (!validActionId || !validReason) {
    throw new TypeError("STOP resolution requires a unique action ID and printable resolution reason")
  }
}

function createParsedCommandArguments() {
  return {
    contextPath: null,
    operatorId: null,
    actionId: null,
    resolutionReason: null,
    causeFixed: false,
    help: false,
    version: false,
  }
}

function handleVersionOption({ argument, args, parsed }) {
  if (argument !== "--version") {
    return false
  }
  if (args.length !== 1) {
    throw new Error("--version must be used alone")
  }
  parsed.version = true
  return true
}

function handleBooleanOption({ argument, parsed }) {
  if (argument === "--help") {
    parsed.help = true
    return true
  }
  if (argument === "--cause-fixed") {
    if (parsed.causeFixed) {
      throw new Error("Duplicate --cause-fixed argument")
    }
    parsed.causeFixed = true
    return true
  }
  return false
}

function readValueOption({ args, index, argument, parsed }) {
  const key = VALUE_OPTIONS[argument]
  if (!key) {
    throw new Error(`Unknown argument: ${argument}`)
  }
  const value = args[index + 1]
  if (typeof value !== "string" || value.length === 0 || value.startsWith("--")) {
    throw new Error(`Missing value for ${argument}`)
  }
  if (parsed[key] !== null) {
    throw new Error(`Duplicate argument: ${argument}`)
  }
  parsed[key] = value
  return index + 1
}

function validateParsedCommandArguments(parsed) {
  for (const key of ["contextPath", "operatorId", "actionId", "resolutionReason"]) {
    if (!parsed[key]) {
      throw new Error(`Missing required argument: ${key}`)
    }
  }
  if (!parsed.causeFixed) {
    throw new Error("Explicit --cause-fixed confirmation is required")
  }
  validateCommandMetadata(parsed)
  return parsed
}

/**
 * Parse the offline STOP-resolution command arguments.
 * @param {string[]} args
 * @returns {{contextPath: string|null, operatorId: string|null, actionId: string|null, resolutionReason: string|null, causeFixed: boolean, help: boolean, version: boolean}}
 */
export function parseLegacyPositionReducerStopArguments(args = []) {
  const parsed = createParsedCommandArguments()
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]
    if (handleVersionOption({
      argument,
      args,
      parsed,
    })) {
      continue
    }
    if (handleBooleanOption({
      argument,
      parsed,
    })) {
      continue
    }
    index = readValueOption({
      args,
      index,
      argument,
      parsed,
    })
  }
  if (parsed.help || parsed.version) {
    return parsed
  }
  return validateParsedCommandArguments(parsed)
}

function validateResolutionContext(context) {
  const validSession = typeof context?.runtimeSessionId === "string" &&
    context.runtimeSessionId.trim().length > 0
  const validBlocker = typeof context?.blockerId === "string" &&
    /^[a-f0-9]{64}$/.test(context.blockerId)
  const validEvidence = context?.reconciliation &&
    typeof context.reconciliation === "object" &&
    context?.accounting &&
    typeof context.accounting === "object"
  if (!validSession || !validBlocker || !validEvidence) {
    throw new TypeError("STOP resolution context requires runtime session, exact blocker ID, reconciliation, and accounting evidence")
  }
}

function createResolutionStore({ context, env }) {
  const directory = resolveOperationalStateDirectory({ env })
  return createFileOperationalStateStore({
    directory,
    runtimeSessionId: context.runtimeSessionId,
  })
}

async function verifyResolutionReadback({
  operationalStateStore,
  blockerId,
  operatorId,
  actionId,
  resolutionReason,
  evidenceDigest,
}) {
  const read = await operationalStateStore.readAll()
  if (read?.ok !== true || !Array.isArray(read.data?.records)) {
    throw new Error("STOP resolution readback requires a verified Operational State Store snapshot")
  }
  const resolvedRecord = read.data.records.find((entry) =>
    entry.factType === "SAFETY_BLOCKER_RESOLVED" &&
    entry.data?.blockerId === blockerId &&
    entry.data?.actionId === actionId
  )
  const exactReadback = resolvedRecord?.data?.operatorId === operatorId &&
    resolvedRecord.data.operatorAuthMethod === "OS_ACCOUNT" &&
    resolvedRecord.data.resolutionReason === resolutionReason &&
    resolvedRecord.data.evidenceDigest === evidenceDigest &&
    Array.isArray(resolvedRecord.data.actionBlockerIds) &&
    resolvedRecord.data.actionBlockerIds.length === 1 &&
    resolvedRecord.data.actionBlockerIds[0] === blockerId
  if (!exactReadback) {
    throw new Error("STOP resolution did not persist the exact authenticated operator action")
  }
  return resolvedRecord
}


async function readResolutionContext({ parsed, cwd, readContext }) {
  const contextText = await readContext(
    path.resolve(cwd, parsed.contextPath),
    "utf8",
  )
  const context = JSON.parse(contextText)
  validateResolutionContext(context)
  return context
}

async function createResolutionWorkflow({ context, env, createStore, createWorkflow }) {
  const operationalStateStore = await createStore({
    context,
    env,
  })
  const workflowResult = await createWorkflow({
    operationalStateStore,
    isAuthenticatedLocalOperatorIdentity,
  })
  if (workflowResult?.ok !== true) {
    throw new Error(
      workflowResult?.errors?.[0]?.message ??
        "Legacy Position Reducer STOP workflow could not be created",
    )
  }
  const workflow = workflowResult.data
  if (workflow.getBlockerId() !== context.blockerId) {
    throw new Error("STOP resolution context blocker ID does not match the active durable STOP")
  }
  return {
    operationalStateStore,
    workflow,
  }
}

function createReconciliationEvidence({ context, parsed, operatorIdentity }) {
  return {
    ...context.reconciliation,
    operatorId: parsed.operatorId,
    operatorAuthMethod: operatorIdentity.authMethod,
    actionId: parsed.actionId,
    resolutionReason: parsed.resolutionReason,
    blockerIds: [context.blockerId],
  }
}

async function resolveAndVerify({ workflow, operationalStateStore, context, parsed, operatorIdentity }) {
  const reconciliation = createReconciliationEvidence({
    context,
    parsed,
    operatorIdentity,
  })
  const result = await workflow.resolve({
    operatorIdentity,
    operatorId: parsed.operatorId,
    actionId: parsed.actionId,
    resolutionReason: parsed.resolutionReason,
    causeFixed: true,
    reconciliation,
    accounting: context.accounting,
  })
  if (result?.ok !== true) {
    throw new Error(
      result?.errors?.[0]?.message ?? "Legacy Position Reducer STOP resolution failed",
    )
  }
  const resolvedRecord = await verifyResolutionReadback({
    operationalStateStore,
    blockerId: context.blockerId,
    operatorId: parsed.operatorId,
    actionId: parsed.actionId,
    resolutionReason: parsed.resolutionReason,
    evidenceDigest: result.data.evidenceDigest,
  })
  return {
    result,
    resolvedRecord,
  }
}

function createResolutionSummary({ context, parsed, operatorIdentity, workflow, resolvedRecord }) {
  const requiresControlledRestart = workflow.requiresControlledRestart?.() === true
  const admissionBlocked = {
    buy: workflow.isBuyAdmissionBlocked?.() === true,
    sell: workflow.isSellAdmissionBlocked?.() === true,
  }
  if (!requiresControlledRestart || !admissionBlocked.buy || !admissionBlocked.sell) {
    throw new Error("STOP resolution must leave both in-process admission gates blocked for controlled restart")
  }
  return {
    ok: true,
    data: {
      blockerId: context.blockerId,
      operatorId: parsed.operatorId,
      operatorAuthMethod: operatorIdentity.authMethod,
      actionId: parsed.actionId,
      resolutionRecordId: resolvedRecord.factId ?? null,
      durableReadbackVerified: true,
      readiness: "BLOCKED",
      requiresControlledRestart,
      admissionBlocked,
      runtimeStateReset: false,
      tradingResumed: false,
    },
  }
}

async function executeResolution({
  parsed,
  operatorIdentity,
  env,
  cwd,
  readContext,
  createStore,
  createWorkflow,
  writeOutput,
}) {
  const context = await readResolutionContext({
    parsed,
    cwd,
    readContext,
  })
  const { operationalStateStore, workflow } = await createResolutionWorkflow({
    context,
    env,
    createStore,
    createWorkflow,
  })
  const { resolvedRecord } = await resolveAndVerify({
    workflow,
    operationalStateStore,
    context,
    parsed,
    operatorIdentity,
  })
  const summary = createResolutionSummary({
    context,
    parsed,
    operatorIdentity,
    workflow,
    resolvedRecord,
  })
  writeOutput(JSON.stringify(summary, null, 2))
  return 0
}

function printCommandIdentity({ printIdentity, identityStdout, scriptName, writeError }) {
  try {
    printIdentity({
      packageRoot,
      repositoryRoot,
      scriptName,
      stdout: identityStdout,
    })
    return true
  } catch (error) {
    writeError(error.message)
    return false
  }
}

function parseCommandArguments({ args, writeError }) {
  try {
    return parseLegacyPositionReducerStopArguments(args)
  } catch (error) {
    writeError(error.message)
    return null
  }
}

function resolveHelpOrVersion({ parsed, writeOutput }) {
  if (parsed.version) {
    return 0
  }
  if (parsed.help) {
    writeOutput(HELP)
    return 0
  }
  return null
}

function authenticateCommandOperator({ parsed, getUserInfo, writeError }) {
  try {
    return authenticateLocalOperator({
      operatorId: parsed.operatorId,
      getUserInfo,
    })
  } catch (error) {
    writeError(error.message)
    return null
  }
}

async function executeResolutionSafely(options) {
  try {
    return await executeResolution(options)
  } catch (error) {
    options.writeError(error.message)
    return 1
  }
}

function normalizeCommandOptions(options = {}) {
  return {
    args: process.argv.slice(2),
    env: process.env,
    cwd: process.cwd(),
    getUserInfo: os.userInfo,
    readContext: readFile,
    createStore: createResolutionStore,
    createWorkflow: createLegacyPositionReducerStopWorkflow,
    writeOutput: (value) => process.stdout.write(`${value}\n`),
    writeError: (value) => defaultLogger.error(value),
    scriptName: DEFAULT_SCRIPT_NAME,
    printIdentity: printCliIdentity,
    identityStdout: process.stdout,
    ...options,
  }
}

async function executeLegacyPositionReducerStopCommand(options) {
  const {
    args,
    env,
    cwd,
    getUserInfo,
    readContext,
    createStore,
    createWorkflow,
    writeOutput,
    writeError,
    scriptName,
    printIdentity,
    identityStdout,
  } = options
  const identityPrinted = printCommandIdentity({
    printIdentity,
    identityStdout,
    scriptName,
    writeError,
  })
  if (!identityPrinted) {
    return 1
  }
  const parsed = parseCommandArguments({
    args,
    writeError,
  })
  if (!parsed) {
    return 1
  }
  const earlyExit = resolveHelpOrVersion({
    parsed,
    writeOutput,
  })
  if (earlyExit !== null) {
    return earlyExit
  }
  const operatorIdentity = authenticateCommandOperator({
    parsed,
    getUserInfo,
    writeError,
  })
  if (!operatorIdentity) {
    return 1
  }
  return executeResolutionSafely({
    parsed,
    operatorIdentity,
    env,
    cwd,
    readContext,
    createStore,
    createWorkflow,
    writeOutput,
    writeError,
  })
}

/**
 * Print source identity before parsing or operator work. --version exits without authentication,
 * evidence reads, store creation or mutations.
 * @param {object} options
 * @returns {Promise<0|1>}
 */
export async function runLegacyPositionReducerStopCommand(options = {}) {
  return executeLegacyPositionReducerStopCommand(
    normalizeCommandOptions(options),
  )
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await runLegacyPositionReducerStopCommand()
}
