import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { PassThrough } from "node:stream"
import { configureHarvesterLogging as configureHarvesterLoggingUseCase, createHarvesterConsoleTransport as createHarvesterConsoleTransportUseCase } from "./configure-harvester-logging.js"
import { strategyLogMarkers } from "../../bootstrap/strategy-metadata.js"

const configureHarvesterLogging = (options = {}) => configureHarvesterLoggingUseCase({
  ...options,
  strategyLogMarkers,
})
const createHarvesterConsoleTransport = (options = {}) => createHarvesterConsoleTransportUseCase({
  ...options,
  strategyLogMarkers,
})
import { createHarvesterLogSessionPaths } from "./create-harvester-log-session-paths.js"
import { HARVESTER_ERROR_CATALOG } from "./harvester-error-catalog.js"

const ANSI_ESCAPE = String.fromCharCode(27)

async function assertCompletedSessionEvidence({ sessionDebugPath } = {}) {
  const sessionDirectory = path.dirname(sessionDebugPath)
  const identity = JSON.parse(await readFile(path.join(sessionDirectory, "process-identity.json"), "utf8"))
  const loggerCompletion = JSON.parse(await readFile(path.join(sessionDirectory, "log-streams-completed.json"), "utf8"))
  assert.equal(identity.runtimeSessionId, "session-one", "Direct starts must persist their immutable process identity.")
  assert.equal(loggerCompletion.runtimeSessionId, "session-one", "Logger flush metadata must retain the same runtime identity.")
  assert.deepEqual(loggerCompletion.streams, {
    harvesterLog: true,
    traceLog: true,
  }, "Both structured streams must be confirmed flushed.")
  const completion = JSON.parse(await readFile(path.join(sessionDirectory, "process-completed.json"), "utf8"))
  assert.equal(completion.runtimeSessionId, "session-one", "Completion metadata must retain the immutable process identity.")
  assert.equal(completion.logStreamsComplete, true, "Completion is written only after both DEBUG and TRACE transports flush successfully.")
  assert.equal(completion.processId, process.pid, "The completion record must identify the owning process.")
  assert.ok(Date.parse(completion.endedAt) >= Date.parse(completion.startedAt), "The completion record must retain its lifecycle end time.")
}

function createLogger() {
  const transports = new Map()
  const levels = []
  return {
    transports,
    levels,
    addTransport(transport) {
      if (transports.has(transport.name)) {throw new Error("duplicate transport")}
      transports.set(transport.name, transport)
    },
    async removeTransport(name) {
      const transport = transports.get(name)
      if (!transport) {return false}
      transports.delete(name)
      await transport.close?.()
      return true
    },
    setLevel(input) {
      levels.push(input)
      return { transports: [...transports.values()].map(({ name, level }) => ({ name,
level })) }
    },
  }
}

function assertCataloguedConsoleEntry({ lines, entry } = {}) {
  const lineIndex = lines.findIndex((candidate) => candidate.includes(entry.errorCode))
  const line = lines[lineIndex]
  assert.ok(line, `Console output must retain catalog identifier ${entry.errorCode}.`)
  assert.ok(line.length <= 200, `Console output for ${entry.errorCode} must fit the configured line budget.`)
  assert.ok(line.includes(`${entry.severity} [${entry.errorCode}]`), `Console output for ${entry.errorCode} must use catalog severity.`)
  assert.ok(line.includes(entry.failureStage), `Console output for ${entry.errorCode} must identify its failure stage.`)
  assert.ok(line.includes(entry.operatorAction), `Console output for ${entry.errorCode} must preserve operator remediation.`)
  const firstCause = line.match(/cause=(.*?) \| action=/)?.[1]
  assert.ok(firstCause, `Console output for ${entry.errorCode} must preserve its concrete cause.`)
  const continuationLines = []
  for (let index = lineIndex + 1; index < lines.length && lines[index].includes("cause+"); index += 1) {
    continuationLines.push(lines[index])
  }
  for (const continuationLine of continuationLines) {
    assert.ok(continuationLine.length <= 200, "Every cause continuation must respect the console line budget.")
  }
  const continuationCause = continuationLines
    .map((continuationLine) => continuationLine.slice(continuationLine.indexOf("cause+") + 6))
    .join("")
  const initialCause = firstCause.endsWith("...") ? firstCause.slice(0, -3) : firstCause
  let expectedCause = `concrete cause for ${entry.errorCode}`
  if (entry.errorCode === "HARVESTER_ORDER_HISTORY_PERSISTENCE_FAILED") {
    expectedCause = `ERR_SQLITE_ERROR: concrete cause for ${entry.errorCode}`
  }
  if (entry.errorCode === "HARVESTER_STARTUP_FAILED") {
    expectedCause = `ERR_PROVIDER_HANDSHAKE: concrete cause for ${entry.errorCode}`
  }
  assert.equal(
    `${initialCause}${continuationCause}`,
    expectedCause,
    `Console output for ${entry.errorCode} must preserve the complete concrete cause.`,
  )
}

test("configures independent DEBUG and TRACE JSONL files and INFO console threshold", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "harvester-logs-"))
  const logger = createLogger()
  try {
    const logging = await configureHarvesterLogging({ logger,
directory,
processIdentity: { startedAt: "2026-11-05T12:00:00.000Z",
runtimeSessionId: "session-one" } })
    assert.deepEqual(logger.levels, [{ transport: "console",
level: "info" }])
    assert.equal(logger.transports.get("console").level, "info")
    assert.equal(logger.transports.get("harvester-debug-file").level, "debug")
    assert.equal(logger.transports.get("harvester-trace-file").level, "trace")

    const entry = {
      timestamp: "2026-11-05T12:00:00.000Z",
      level: "debug",
      method: "debug",
      data: { message: "diagnostic",
symbol: "ZROUSDT" },
    }
    await logger.transports.get("harvester-debug-file").write(entry)
    await logger.transports.get("harvester-trace-file").write({ ...entry,
level: "trace" })

    const debugLines = (await readFile(path.join(directory, "cumulative", "harvester.log"), "utf8")).trim().split("\n")
    const traceLines = (await readFile(path.join(directory, "cumulative", "trace.log"), "utf8")).trim().split("\n")
    const sessionDebugPath = path.join(directory, "sessions", "2026-11-05_12-00-00-session-one", "harvester.log")
    const sessionTracePath = path.join(directory, "sessions", "2026-11-05_12-00-00-session-one", "trace.log")
    assert.deepEqual(JSON.parse(debugLines[0]), entry)
    assert.equal(JSON.parse(traceLines[0]).level, "trace")
    assert.deepEqual(JSON.parse((await readFile(sessionDebugPath, "utf8")).trim()), entry, "each run must receive a timestamped DEBUG session file")
    assert.equal(JSON.parse((await readFile(sessionTracePath, "utf8")).trim()).level, "trace", "each run must receive a matching timestamped TRACE session file")

    await logging.close()
    await assertCompletedSessionEvidence({ sessionDebugPath })
    assert.deepEqual(
      (await readdir(directory)).sort(),
      ["cumulative", "sessions"],
      "The logs root must contain only the cumulative and per-process grouping directories",
    )
    assert.deepEqual([...logger.transports.keys()], ["console"])
  } finally {
    await rm(directory, { recursive: true,
force: true })
  }
})

test("fails clearly when the shared logger transport API is unavailable", async () => {
  await assert.rejects(
    configureHarvesterLogging({ logger: {},
directory: os.tmpdir() }),
    /shared utils dependency first/,
  )
})


test("formats console entries as one compact line while retaining structured fields", () => {
  const output = new PassThrough()
  let written = ""
  output.on("data", (chunk) => {
    written += chunk.toString()
  })
  const transport = createHarvesterConsoleTransport({ output })

  transport.write({
    timestamp: "2026-11-05T12:00:00.000Z",
    level: "info",
    data: {
      message: "Market price evaluated",
      symbol: "ZROUSDT",
      price: "1.74100000",
    },
  })

  assert.equal(written.trim().split("\n").length, 1)
  assert.match(written, /Market price evaluated/)
  assert.doesNotMatch(written, /INFO Market price evaluated/)
  assert.match(written, /"symbol":"ZROUSDT"/)
  assert.match(written, /"price":"1.74100000"/)
  output.destroy()
})


test("renders Portfolio Stats as a concise readable summary instead of JSON", () => {
  const output = new PassThrough()
  let written = ""
  output.on("data", (chunk) => {
    written += chunk.toString()
  })
  const transport = createHarvesterConsoleTransport({
    output,
    color: false,
  })

  transport.write({
    timestamp: "2026-11-05T12:00:00.000Z",
    level: "info",
    data: {
      message: "Portfolio Stats",
      strategyId: "CG_coinGrabber",
      symbol: "DOGEUSDT",
      inventory: {
        activeBaseQuantity: "0 DOGE",
        freeBaseQuantity: "3.4 DOGE",
        totalBaseQuantity: "3.4 DOGE",
      },
      accounting: {
        spent: "0 USDT",
        quoteNetCashFlow: "0.02045485 USDT",
      },
    },
  })

  const line = written.trim()
  assert.match(
    line,
    /^12:00:00 🟡 \[CG\] PORTFOLIO/,
    "Console timestamps must use the same compact 24-hour local-time format as order lifecycle records.",
  )
  assert.match(
    line,
    /🟡 \[CG\] PORTFOLIO DOGEUSDT: amount: 3\.4 \| earned: 3\.4 \| spent: 0 \| net: 0\.020$/,
    "The operator console must show total coins, retained coins earned from completed cycles, current-cycle spent value, and cumulative net quote cash flow.",
  )
  assert.doesNotMatch(
    line,
    /\{|\}|activeBaseQuantity|freeBaseQuantity|totalBaseQuantity|quoteNetCashFlow/,
    "Portfolio Stats must not expose nested JSON or internal field names in the operator-facing terminal.",
  )
  assert.ok(
    line.length <= 200,
    "The concise Portfolio summary must fit the ordinary terminal line budget.",
  )
  output.destroy()
})

test("prints every enabled market symbol in the subscriptions-ready summary", () => {
  const output = new PassThrough()
  let written = ""
  output.on("data", (chunk) => {
    written += chunk.toString()
  })
  const transport = createHarvesterConsoleTransport({
    output,
    color: false,
  })

  transport.write({
    timestamp: "2026-11-16T01:17:01.000Z",
    level: "info",
    data: {
      message: "Market data subscriptions ready",
      enabledSymbols: ["LINKUSDT", "ZROUSDT", "DOGEUSDT", "ADAUSDT"],
    },
  })

  assert.match(written, /"enabledSymbols":\["LINKUSDT","ZROUSDT","DOGEUSDT","ADAUSDT"\]/)
  output.destroy()
})

test("suppresses consecutive duplicate console entries and reports their count", () => {
  const output = new PassThrough()
  let written = ""
  output.on("data", (chunk) => {
    written += chunk.toString()
  })
  const transport = createHarvesterConsoleTransport({ output })
  const entry = {
    timestamp: "2026-11-05T12:00:00.000Z",
    level: "info",
    data: { message: "Market data ready",
symbol: "ZROUSDT",
price: "1.70" },
  }

  transport.write(entry)
  transport.write({ ...entry,
timestamp: "2026-11-05T12:00:01.000Z" })
  transport.write({ ...entry,
timestamp: "2026-11-05T12:00:02.000Z" })
  transport.write({ ...entry,
timestamp: "2026-11-05T12:00:03.000Z",
data: { ...entry.data,
price: "1.71" } })
  transport.close()

  assert.equal((written.match(/Market data ready/g) ?? []).length, 2)
  assert.match(written, /"price":"1.70"/)
  assert.match(written, /"price":"1.71"/)
  assert.match(written, /repeated 2 additional time\(s\)/)
  output.destroy()
})


test("keeps INFO output concise and excludes stack traces and audit internals", () => {
  const output = new PassThrough()
  let written = ""
  output.on("data", (chunk) => {
    written += chunk.toString()
  })
  const transport = createHarvesterConsoleTransport({ output })

  transport.write({
    timestamp: "2026-11-05T19:57:24.000Z",
    level: "error",
    data: {
      message: "Harvester broker workflow startup step failed",
      errorName: "Error",
      errorMessage: "Conservative TESTNET startup blocked: account has 2 open orders without matching durable Harvester ownership",
      errorStack: "Error: full stack trace with local filesystem paths and source line numbers",
      orderCount: 2,
      readiness: "BLOCKED",
      symbols: ["DOGEUSDT", "ZROUSDT"],
      sourceAssetCount: 517,
      auditReasons: ["UNRESOLVED_OWNED_ORDERS:2"],
      fingerprint: "{\"internal\":\"diagnostic\"}",
    },
  })

  const line = written.trim()
  assert.match(line, /ERROR Harvester broker workflow startup step failed/)
  assert.match(line, /"errorMessage"/)
  assert.match(line, /"orderCount":2/)
  assert.doesNotMatch(line, /errorStack|sourceAssetCount|auditReasons|fingerprint|filesystem paths/)
  assert.ok(line.length <= 200, "console line should remain bounded")
  output.destroy()
})


test("retains the machine-readable Journal error code in compact console output", () => {
  const output = new PassThrough()
  let written = ""
  output.on("data", (chunk) => {
    written += chunk.toString()
  })
  const transport = createHarvesterConsoleTransport({ output })

  transport.write({
    timestamp: "2026-11-09T12:00:00.000Z",
    level: "error",
    data: {
      message: "Optional Harvester Journal startup failed",
      errorCode: "JOURNAL_DIRECTORY_LOCKED",
    },
  })

  assert.ok(written.includes("WARN [JOURNAL_DIRECTORY_LOCKED]"))
  assert.ok(written.includes("stage=JOURNAL_WRITER_ACQUISITION"))
  assert.ok(written.includes("action=Verify no active writer before removing only the stale lock."))
  assert.ok(written.trim().split("\n").every((line) => line.length <= 200), "Every continuation line must remain bounded.")
  output.destroy()
})


test("colors INFO blue and DEBUG magenta when terminal colors are enabled", () => {
  const output = new PassThrough()
  let written = ""
  output.on("data", (chunk) => {
    written += chunk.toString()
  })
  const transport = createHarvesterConsoleTransport({ output,
color: true })

  transport.write({
    timestamp: "2026-11-05T12:00:00.000Z",
    level: "info",
    data: { message: "Harvester ready" },
  })
  transport.write({
    timestamp: "2026-11-05T12:00:01.000Z",
    level: "debug",
    data: { message: "Detailed diagnostic" },
  })

  assert.match(written, new RegExp(`${ANSI_ESCAPE}\\[34m.*Harvester ready${ANSI_ESCAPE}\\[0m`))
  assert.match(written, new RegExp(`${ANSI_ESCAPE}\\[35m.*DEBUG Detailed diagnostic${ANSI_ESCAPE}\\[0m`))
  output.destroy()
})

test("does not emit ANSI color codes when color is disabled", () => {
  const output = new PassThrough()
  let written = ""
  output.on("data", (chunk) => {
    written += chunk.toString()
  })
  const transport = createHarvesterConsoleTransport({
    output,
    color: false,
  })

  transport.write({
    timestamp: "2026-11-05T12:00:00.000Z",
    level: "info",
    data: { message: "Plain terminal output" },
  })

  assert.doesNotMatch(written, new RegExp(`${ANSI_ESCAPE}\\[`))
  assert.match(written, /Plain terminal output/)
  output.destroy()
})


test("renders semantic SUCCESS and SYSTEM methods with distinct colors without redundant labels", () => {
  const output = new PassThrough()
  let written = ""
  output.on("data", (chunk) => {
    written += chunk.toString()
  })
  const transport = createHarvesterConsoleTransport({ output,
color: true })
  const data = { message: "Lifecycle event" }

  transport.write({
    timestamp: "2026-11-05T12:00:00.000Z",
    level: "info",
    method: "success",
    data,
  })
  transport.write({
    timestamp: "2026-11-05T12:00:01.000Z",
    level: "info",
    method: "system",
    data,
  })
  transport.write({
    timestamp: "2026-11-05T12:00:02.000Z",
    level: "info",
    method: "info",
    data,
  })
  transport.close()

  assert.match(written, new RegExp(`${ANSI_ESCAPE}\\[32m.*SUCCESS Lifecycle event${ANSI_ESCAPE}\\[0m`))
  assert.match(written, new RegExp(`${ANSI_ESCAPE}\\[36m.*Lifecycle event${ANSI_ESCAPE}\\[0m`))
  assert.match(written, new RegExp(`${ANSI_ESCAPE}\\[34m.*Lifecycle event${ANSI_ESCAPE}\\[0m`))
  assert.equal((written.match(/Lifecycle event/g) ?? []).length, 3)
  assert.doesNotMatch(written, /SYSTEM Lifecycle event/)
  assert.doesNotMatch(written, /repeated/)
  output.destroy()
})

test("keeps colored semantic labels within the configured console line limit", () => {
  const output = new PassThrough()
  let written = ""
  output.on("data", (chunk) => {
    written += chunk.toString()
  })
  const transport = createHarvesterConsoleTransport({ output,
color: true })

  transport.write({
    timestamp: "2026-11-05T12:00:00.000Z",
    level: "info",
    method: "success",
    data: { message: "x".repeat(240) },
  })

  const plainLine = written.replace(new RegExp(`${ANSI_ESCAPE}\\[[0-9;]*m`, "g"), "").trimEnd()
  assert.ok(plainLine.length <= 200)
  output.destroy()
})

test("omits INFO labels while retaining DEBUG, WARN, and ERROR labels", () => {
  const output = new PassThrough()
  let written = ""
  output.on("data", (chunk) => {
    written += chunk.toString()
  })
  const transport = createHarvesterConsoleTransport({
    output,
    color: false,
  })

  for (const [level, message] of [
    ["INFO", "Informational event"],
    ["DEBUG", "Debug detail"],
    ["WARN", "Warning event"],
    ["ERROR", "Failure event"],
  ]) {
    transport.write({
      timestamp: "2026-11-05T12:00:00.000Z",
      level: level.toLowerCase(),
      method: level,
      data: { message },
    })
  }

  assert.match(written, / Informational event/)
  assert.doesNotMatch(written, /INFO Informational event/)
  assert.match(written, /DEBUG Debug detail/)
  assert.match(written, /WARN Warning event/)
  assert.match(written, /ERROR Failure event/)
  output.destroy()
})

test("appends cumulative logs while keeping separate timestamped session histories", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "harvester-log-sessions-"))
  try {
    const firstLogger = createLogger()
    const firstSession = await configureHarvesterLogging({ logger: firstLogger,
directory,
processIdentity: { startedAt: "2026-11-05T12:00:00.000Z",
runtimeSessionId: "first-session" } })
    const firstEntry = { timestamp: "2026-11-05T12:00:01.000Z",
level: "debug",
data: { message: "first run" } }
    await firstLogger.transports.get("harvester-debug-file").write(firstEntry)
    await firstSession.close()

    const secondLogger = createLogger()
    const secondSession = await configureHarvesterLogging({ logger: secondLogger,
directory,
processIdentity: { startedAt: "2026-11-05T13:00:00.000Z",
runtimeSessionId: "second-session" } })
    const secondEntry = { timestamp: "2026-11-05T13:00:01.000Z",
level: "debug",
data: { message: "second run" } }
    await secondLogger.transports.get("harvester-debug-file").write(secondEntry)
    await secondSession.close()

    const cumulativeEntries = (await readFile(path.join(directory, "cumulative", "harvester.log"), "utf8")).trim().split("\n").map((line) => JSON.parse(line))
    assert.deepEqual(cumulativeEntries, [firstEntry, secondEntry], "cumulative logs must retain entries from previous and current sessions")
    const firstEntries = (await readFile(path.join(directory, "sessions", "2026-11-05_12-00-00-first-session", "harvester.log"), "utf8")).trim().split("\n").map((line) => JSON.parse(line))
    const secondEntries = (await readFile(path.join(directory, "sessions", "2026-11-05_13-00-00-second-session", "harvester.log"), "utf8")).trim().split("\n").map((line) => JSON.parse(line))
    assert.deepEqual(firstEntries, [firstEntry], "the first session file must contain only first-run diagnostics")
    assert.deepEqual(secondEntries, [secondEntry], "the second session file must contain only second-run diagnostics")
  } finally {
    await rm(directory, { recursive: true,
force: true })
  }
})


test("preserves pre-existing transports after partial logging setup failure", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "harvester-logs-existing-transport-"))
  const logger = createLogger()
  let existingDebugCloseCount = 0
  const existingDebugTransport = {
    name: "harvester-debug-file",
    level: "debug",
    write() {},
    close() { existingDebugCloseCount += 1 },
  }
  const processIdentity = {
    startedAt: "2026-11-09T12:10:00.000Z",
    runtimeSessionId: "existing-debug",
  }
  const sessionPaths = createHarvesterLogSessionPaths({
    directory,
    startedAt: processIdentity.startedAt,
    runtimeSessionId: processIdentity.runtimeSessionId,
  })
  try {
    logger.addTransport(existingDebugTransport)
    await mkdir(sessionPaths.sessionDirectory, { recursive: true })
    await writeFile(sessionPaths.trace, "preserve trace session\\n")

    await assert.rejects(
      configureHarvesterLogging({ logger,
directory,
processIdentity }),
      /EEXIST/,
      "a TRACE session collision must fail setup",
    )

    assert.equal(
      logger.transports.get("harvester-debug-file"),
      existingDebugTransport,
      "failed setup must not remove or close a pre-existing DEBUG transport",
    )
    assert.equal(existingDebugCloseCount, 0, "the existing DEBUG transport must remain open")
    assert.deepEqual(
      [...logger.transports.keys()],
      ["harvester-debug-file"],
      "failed setup must leave the logger's original transport configuration intact",
    )
    assert.equal(
      await readFile(sessionPaths.trace, "utf8"),
      "preserve trace session\\n",
      "failed setup must preserve the colliding session file",
    )
  } finally {
    await rm(directory, { recursive: true,
force: true })
  }
})

test("rejects an existing session file before registering transports or leaking streams", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "harvester-logs-collision-"));
  const logger = createLogger();
  const sessionFile = path.join(directory, "sessions", "2026-11-09_12-00-00-session-collision", "harvester.log");
  try {
    await mkdir(path.dirname(sessionFile), { recursive: true });
    await writeFile(sessionFile, "preserve existing session\n");
    await assert.rejects(
      configureHarvesterLogging({
        logger,
        directory,
        processIdentity: {
          startedAt: "2026-11-09T12:00:00.000Z",
          runtimeSessionId: "session-collision",
        },
      }),
      /EEXIST/,
      "a session filename collision must fail startup instead of silently omitting or mixing a session",
    );
    assert.equal(logger.transports.size, 0, "failed logging setup must not leave partially registered transports");
    assert.equal(
      await readFile(sessionFile, "utf8"),
      "preserve existing session\n",
      "exclusive session creation must never truncate an existing session file",
    );
    assert.deepEqual(
      (await readdir(directory)).sort(),
      ["cumulative", "sessions"],
      "failed setup must close its cumulative stream while preserving the pre-existing session file inside the session grouping directory",
    );
  } finally {
    await rm(directory, { recursive: true,
force: true });
  }
});

async function writeHarvesterLogSession({ directory, processIdentity, index }) {
  const logger = createLogger()
  const logging = await configureHarvesterLogging({
    logger,
    directory,
    processIdentity,
  })
  const debugEntry = {
    timestamp: processIdentity.startedAt,
    level: "debug",
    method: "debug",
    data: { message: `session diagnostic ${index + 1}` },
  }
  await logger.transports.get("harvester-debug-file").write(debugEntry)
  await logger.transports.get("harvester-trace-file").write({
    ...debugEntry,
    level: "trace",
    method: "trace",
  })
  await logging.close()
  assert.deepEqual([...logger.transports.keys()], ["console"])
}

async function assertHarvesterLogSessionHistory({ directory, sessionIdentities }) {
  const debugPath = path.join(directory, "cumulative", "harvester.log")
  const tracePath = path.join(directory, "cumulative", "trace.log")
  const readEntries = async (filePath) => (await readFile(filePath, "utf8"))
    .trim().split("\n").map((line) => JSON.parse(line))
  const debugEntries = await readEntries(debugPath)
  const traceEntries = await readEntries(tracePath)
  const expectedMessages = ["session diagnostic 1", "session diagnostic 2"]
  assert.deepEqual(debugEntries.map(({ data }) => data.message), expectedMessages)
  assert.deepEqual(traceEntries.map(({ data }) => data.message), expectedMessages)

  for (const processIdentity of sessionIdentities) {
    const sessionPaths = createHarvesterLogSessionPaths({
      directory,
      ...processIdentity,
    })
    const debugLines = (await readFile(sessionPaths.debug, "utf8")).trim().split("\n")
    const traceLines = (await readFile(sessionPaths.trace, "utf8")).trim().split("\n")
    assert.equal(debugLines.length, 1)
    assert.equal(traceLines.length, 1)
  }
}

test("appends cumulative files while isolating and flushing consecutive process sessions", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "harvester-log-restarts-"))
  const sessionIdentities = [
    {
      startedAt: "2026-11-09T12:00:00.000Z",
      runtimeSessionId: "first-run",
    },
    {
      startedAt: "2026-11-09T12:01:00.000Z",
      runtimeSessionId: "second-run",
    },
  ]
  try {
    for (const [index, processIdentity] of sessionIdentities.entries()) {
      await writeHarvesterLogSession({
        directory,
        processIdentity,
        index,
      })
    }
    await assertHarvesterLogSessionHistory({
      directory,
      sessionIdentities,
    })
  } finally {
    await rm(directory, {
      recursive: true,
      force: true,
    })
  }
})

test("closes the already-open DEBUG streams when TRACE session creation fails", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "harvester-logs-partial-"));
  const logger = createLogger();
  const processIdentity = {
    startedAt: "2026-11-09T12:05:00.000Z",
    runtimeSessionId: "trace-collision",
  };
  const sessionPaths = createHarvesterLogSessionPaths({ directory,
...processIdentity });
  const traceSessionFile = sessionPaths.trace;
  try {
    await mkdir(sessionPaths.sessionDirectory, { recursive: true });
    await writeFile(traceSessionFile, "preserve trace history\n");
    await assert.rejects(
      configureHarvesterLogging({ logger,
directory,
processIdentity }),
      /EEXIST/,
      "TRACE session collision must abort setup after cleaning up the already-open DEBUG transport",
    );
    assert.equal(logger.transports.size, 0, "partial startup must not leave any file or console transport registered");
    assert.equal(
      await readFile(traceSessionFile, "utf8"),
      "preserve trace history\n",
      "failed TRACE setup must never overwrite the existing session file",
    );
    assert.equal(
      await readFile(sessionPaths.debug, "utf8"),
      "",
      "the partial DEBUG session file must be closed and remain available as an empty failed-start record",
    );
    assert.deepEqual(
      (await readdir(directory)).sort(),
      ["cumulative", "sessions"],
      "failed partial setup must close every stream without deleting any created or pre-existing log file",
    );
  } finally {
    await rm(directory, { recursive: true,
force: true });
  }
});


test("retains the market symbol and source filter types in compact fatal console summaries", () => {
  const output = new PassThrough()
  let written = ""
  output.on("data", (chunk) => {
    written += chunk.toString()
  })
  const transport = createHarvesterConsoleTransport({ output })

  transport.write({
    timestamp: "2026-11-11T12:00:00.000Z",
    level: "error",
    data: {
      message: "startup failed.",
      errorCode: "HARVESTER_MARKET_UNVALIDATED_EXCHANGE_CONSTRAINTS",
      errorName: "UnvalidatedMarketExchangeConstraintsError",
      symbol: "LINKFDUSD",
      sourceFilterTypes: ["PERCENT_PRICE_BY_SIDE", "MAX_ASSET"],
      errorMessage: "Market LINKFDUSD cannot start because exchange constraints are not validated.",
    },
  })

  assert.match(written, /HARVESTER_MARKET_UNVALIDATED_EXCHANGE_CONSTRAINTS/, "The compact fatal console line must preserve the stable machine-readable failure code.")
  assert.match(written, /LINKFDUSD/, "The compact fatal console line must identify the blocked market.")
  assert.match(written, /PERCENT_PRICE_BY_SIDE/, "The compact fatal console line must retain the leading source filter that caused the block.")
  assert.ok(written.trim().split("\n").every((line) => line.length <= 200), "Every compact fatal console line must remain within its documented output bound.")
  output.destroy()
})

function writeStrategyOrderLifecycleFacts(transport) {
  transport.write({
    timestamp: "2026-11-15T19:14:52",
    level: "info",
    method: "info",
    data: {
      message: "Order lifecycle",
      orderLifecycle: true,
      strategyId: "CG_coinGrabber",
      lifecycleStatus: "SUBMITTED",
      clientOrderId: "h-325e71ba16494aeb875e6e-3",
      symbol: "ZROUSDT",
      side: "SELL",
      quantity: "4.98",
      price: "1.393",
      detail: "Client order ID: h-325e71ba16494aeb875e6e-3",
    },
  })
  transport.write({
    timestamp: "2026-11-15T19:14:53",
    level: "info",
    method: "info",
    data: {
      message: "Order lifecycle",
      orderLifecycle: true,
      strategyId: "RS_recoverySeller",
      lifecycleStatus: "CANCELLED",
      brokerOrderId: "1341115",
      clientOrderId: "h-client-2",
      symbol: "ADAUSDT",
      side: "SELL",
      quantity: "49.90",
      price: "0.15410",
      detail: "Executed: 20 | Cancelled: 29.90",
    },
  })
}

function assertStrategyOrderLifecycleLines(written) {
  const lines = written.trimEnd().split("\n")
  assert.equal(lines.length, 2)
  assert.ok(lines.every((line) => line.length < 130))
  assert.equal(
    lines[0],
    "19:14:52 🟡 [CG] SUBMITTED #pending ZROUSDT SELL 4.98 @ 1.393 h-325e71ba16494aeb875e6e-3",
  )
  assert.doesNotMatch(lines[0], /\| Client:|Client order ID:/)
  assert.equal(
    lines[1],
    "19:14:53 🟣 [LPR] CANCELLED #1341115 ADAUSDT SELL 49.90 @ 0.15410 | Executed: 20 | Cancelled: 29.90",
  )
}

test("keeps strategy-owned order facts on compact single-space lifecycle lines", () => {
  const output = new PassThrough()
  let written = ""
  output.on("data", (chunk) => { written += chunk.toString() })
  const transport = createHarvesterConsoleTransport({
    output,
    color: false,
  })
  writeStrategyOrderLifecycleFacts(transport)
  assertStrategyOrderLifecycleLines(written)
  output.destroy()
})

test("prints strategy markers with one separator and omits the decorative SYS marker", () => {
  const output = new PassThrough()
  let written = ""
  output.on("data", (chunk) => {
    written += chunk.toString()
  })
  const transport = createHarvesterConsoleTransport({
    output,
    color: false,
  })
  transport.write({
    timestamp: "2026-11-15T19:14:52",
    level: "info",
    method: "info",
    data: {
      message: "Market price evaluated",
      strategyId: "CG_coinGrabber",
    },
  })
  transport.write({
    timestamp: "2026-11-15T19:14:53",
    level: "info",
    method: "system",
    data: {
      message: "Connected; subscribed to 4 enabled market(s). Conservative TESTNET trading is enabled; waiting for validated market prices and user-data readiness.",
    },
  })

  assert.match(
    written,
    /🟡 \[CG\] Market price evaluated/,
    "Strategy-owned records must show the icon and strategy label separated by exactly one space.",
  )
  assert.match(
    written,
    /Binance market-data stream connected; subscriptions: 4\./,
    "The connected market-data summary must report the compact subscription count without stale readiness details.",
  )
  assert.doesNotMatch(
    written,
    /active market subscriptions|Conservative TESTNET trading is enabled|user-data readiness/,
    "The compact connection summary must omit redundant market and trading-readiness prose.",
  )
  assert.doesNotMatch(
    written,
    /⚪ SYS|🪙CG|🟣LPR/,
    "The console must not print the decorative SYS marker or concatenate strategy icons and labels.",
  )
  output.destroy()
})

test("does not suppress identical messages from different strategies", () => {
  const output = new PassThrough()
  let written = ""
  output.on("data", (chunk) => {
    written += chunk.toString()
  })
  const transport = createHarvesterConsoleTransport({
    output,
    color: false,
  })
  for (const [timestamp, strategyId] of [
    ["2026-11-15T19:14:52", "CG_coinGrabber"],
    ["2026-11-15T19:14:53", "RS_recoverySeller"],
  ]) {
    transport.write({
      timestamp,
      level: "info",
      method: "info",
      data: {
        message: "Strategy transition evaluated",
        strategyId,
      },
    })
  }
  assert.equal((written.match(/Strategy transition evaluated/g) ?? []).length, 2)
  assert.match(written, /🟡 \[CG\] Strategy transition evaluated/)
  assert.match(written, /🟣 \[LPR\] Strategy transition evaluated/)
  output.destroy()
})

test("identifies the Binance market-data stream when trading is not enabled", () => {
  const output = new PassThrough()
  let written = ""
  output.on("data", (chunk) => {
    written += chunk.toString()
  })
  const transport = createHarvesterConsoleTransport({
    output,
    color: false,
  })

  transport.write({
    timestamp: "2026-11-15T19:14:54.000Z",
    level: "info",
    method: "system",
    data: {
      message: "Connected; Binance trading mode is TESTNET.",
    },
  })

  assert.match(
    written,
    /Binance market-data stream connected; Binance trading mode is TESTNET\./,
    "A connected read-only runtime must identify its market-data stream instead of reporting an unspecified Binance connection.",
  )
  assert.doesNotMatch(
    written,
    /user-data readiness|user-data stream ready/i,
    "A market-data connection summary must not imply that user-data readiness has been established.",
  )
  transport.close()
  output.destroy()
})

test("renders recovery SELL cancellation requests in the requested compact console format", () => {
  const output = new PassThrough()
  let written = ""
  output.on("data", (chunk) => {
    written += chunk.toString()
  })
  const transport = createHarvesterConsoleTransport({
    output,
    color: false,
  })

  transport.write({
    timestamp: "2026-11-16T04:30:15.000Z",
    level: "info",
    method: "info",
    data: {
      message: "Harvester recovery SELL cancellation requested",
      strategyId: "CG_coinGrabber",
      symbol: "DOGEUSDT",
      reason: "BUY_FILLED_RECALCULATE_RECOVERY_SELL",
      clientOrderId: "h-test",
      brokerOrderId: "1323350",
    },
  })

  assert.equal(
    written.trim(),
    '04:30:15 🟡 [CG] recovery SELL cancellation requested: DOGEUSDT {"reasonCode":"BUY_FILLED_RECALCULATE_RECOVERY_SELL","REASON":"BUY filled; recalculate recovery SELL."}',
    "the recovery SELL cancellation console line must match the requested concise operator format",
  )
  output.destroy()
})

test("compacts rejected lifecycle lines and retains the rejection reason", () => {
  const output = new PassThrough()
  let written = ""
  output.on("data", (chunk) => { written += chunk.toString() })
  const transport = createHarvesterConsoleTransport({
    output,
    color: false,
  })
  transport.write({
    timestamp: "2026-11-26T21:45:17",
    level: "info",
    method: "info",
    data: {
      message: "Order lifecycle",
      orderLifecycle: true,
      strategyId: "CG_coinGrabber",
      lifecycleStatus: "REJECTED",
      brokerOrderId: "3215105",
      symbol: "LINKUSDT",
      side: "BUY",
      quantity: "2",
      price: "9.244",
      detail: "Insufficient quote balance",
    },
  })
  assert.match(
    written,
    /🟡 \[CG\] REJECTED LINKUSDT BUY 2 @ 9\.244 \| Insufficient quote balance/,
    "A rejection summary must retain the strategy, market, exact order facts, and actionable rejection reason.",
  )
  assert.doesNotMatch(
    written,
    /#3215105/,
    "A compact rejection line must omit the broker order ID to prioritize the rejection context.",
  )
  output.destroy()
})

test("abbreviates Operational State Store wording in the terminal", () => {
  const output = new PassThrough()
  let written = ""
  output.on("data", (chunk) => { written += chunk.toString() })
  const transport = createHarvesterConsoleTransport({
    output,
    color: false,
  })
  transport.write({
    timestamp: "2026-11-26T21:45:18",
    level: "info",
    method: "info",
    data: {
      message: "Operational State Store verified",
    },
  })
  assert.match(
    written,
    /OSS verified/,
    "Operator-facing console summaries must abbreviate the long Operational State Store name.",
  )
  assert.doesNotMatch(
    written,
    /Operational State Store/,
    "The full store name must not consume terminal space in operator-facing summaries.",
  )
  output.destroy()
})


test("prints catalog code, exact stage, cause and remediation without cutting off the action", () => {
  const output = new PassThrough()
  let written = ""
  output.on("data", (chunk) => {
    written += chunk.toString()
  })
  const transport = createHarvesterConsoleTransport({
    output,
    color: false,
  })

  transport.write({
    timestamp: "2026-11-28T06:00:00.000Z",
    level: "error",
    method: "error",
    data: {
      message: "Relational trading history is unavailable; legacy order history remains active",
      errorCode: "ERR_SQLITE_ERROR",
      harvesterErrorCode: "HARVESTER_ORDER_HISTORY_PERSISTENCE_FAILED",
      errorStage: "RELATIONAL_MIGRATION_V5",
      errorMessage: "SQLITE_ERROR: no such column: broker_order_id",
    },
  })

  const [line, ...continuationLines] = written.trim().split("\n")
  const lines = [line, ...continuationLines]
  assert.ok(lines.every((candidate) => candidate.length <= 200), "Every operator diagnostic line must respect the terminal line budget.")
  assert.match(line, /HARVESTER_ORDER_HISTORY_PERSISTENCE_FAILED/)
  assert.match(line, /RELATIONAL_MIGRATION_V5/)
  assert.match(line, /SQLITE_ERROR: no such column/)
  assert.match(line, /do not reset DB/)
  assert.ok(lines.length > 1, "A long concrete migration cause must be preserved on continuation lines.")
  output.destroy()
})


test("renders every catalogued startup and degraded failure in bounded console output", () => {
  const output = new PassThrough()
  let written = ""
  output.on("data", (chunk) => {
    written += chunk.toString()
  })
  const transport = createHarvesterConsoleTransport({
    output,
    color: false,
  })
  for (const entry of Object.values(HARVESTER_ERROR_CATALOG)) {
    const isPersistenceFailure = entry.errorCode === "HARVESTER_ORDER_HISTORY_PERSISTENCE_FAILED"
    transport.write({
      timestamp: "2026-11-28T06:00:00.000Z",
      level: "error",
      method: "error",
      data: {
        message: entry.errorCode === "HARVESTER_STARTUP_FAILED"
          ? "startup failed."
          : "catalogued failure",
        errorCode: isPersistenceFailure ? "ERR_SQLITE_ERROR" : entry.errorCode,
        harvesterErrorCode: isPersistenceFailure ? entry.errorCode : undefined,
        causeCode: entry.errorCode === "HARVESTER_STARTUP_FAILED" ? "ERR_PROVIDER_HANDSHAKE" : undefined,
        errorStage: entry.failureStage,
        errorMessage: `concrete cause for ${entry.errorCode}`,
      },
    })
  }
  const lines = written.trim().split("\n")
  for (const entry of Object.values(HARVESTER_ERROR_CATALOG)) {
    assertCataloguedConsoleEntry({
      lines,
      entry,
    })
  }
  output.destroy()
})


test("continues long catalogued causes without exceeding the per-line console budget", () => {
  const output = new PassThrough()
  let written = ""
  output.on("data", (chunk) => {
    written += chunk.toString()
  })
  const transport = createHarvesterConsoleTransport({
    output,
    color: false,
  })
  const cause = `SQLite migration failed: ${Array(20).fill("native constraint detail").join(" ")}`
  transport.write({
    timestamp: "2026-11-28T06:00:00.000Z",
    level: "error",
    method: "error",
    data: {
      message: "startup failed.",
      errorCode: "HARVESTER_STARTUP_FAILED",
      errorStage: "RELATIONAL_MIGRATION_V5",
      errorMessage: cause,
    },
  })

  const lines = written.trim().split("\n")
  assert.ok(lines.length > 1, "A cause longer than the first-line budget must use continuation lines.")
  for (const line of lines) {
    assert.ok(line.length <= 200, "Every diagnostic and continuation line must respect the console line budget.")
  }
  const firstCause = lines[0].match(/cause=(.*?) \| action=/)?.[1]
  assert.ok(firstCause?.endsWith("..."), "The first line must visibly signal that the cause continues.")
  const continuationCause = lines.slice(1).map((line) => line.slice(line.indexOf("cause+") + 6)).join("")
  assert.equal(
    `${firstCause.slice(0, -3)}${continuationCause}`,
    cause,
    "Continuation lines must preserve the complete original cause without omission.",
  )
  output.destroy()
})

 
test("completes a DEV-runner identity with the child process ID", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "harvester-runner-identity-"))
  const startedAt = "2026-11-05T12:00:00.000Z"
  const runtimeSessionId = "session-runner"
  const sessionDirectory = path.join(directory, "sessions", "2026-11-05_12-00-00-session-runner")
  await mkdir(sessionDirectory, { recursive: true })
  await writeFile(path.join(sessionDirectory, "process-identity.json"), JSON.stringify({
    formatVersion: 1,
    application: "harvester",
    environment: process.env.TRADING_MODE ?? "unknown",
    startedAt,
    runtimeSessionId,
    source: {
      branch: "develop",
      commit: "a".repeat(40),
      workingTree: "clean",
    },
  }))
  const logger = createLogger()
  try {
    const logging = await configureHarvesterLogging({
      logger,
      directory,
      processIdentity: {
        startedAt,
        runtimeSessionId,
        processId: process.pid,
        version: "test",
      },
    })
    const identity = JSON.parse(await readFile(path.join(sessionDirectory, "process-identity.json"), "utf8"))
    assert.equal(identity.runtimeSessionId, runtimeSessionId)
    assert.equal(identity.processId, process.pid, "The child must complete the pre-created identity with its own PID.")
    await logging.close()
  } finally {
    await rm(directory, {
      recursive: true,
      force: true,
    })
  }
})

 
test("renders canonical strategy labels immediately after their log icons for the same symbol", () => {
  const output = new PassThrough()
  let written = ""
  output.on("data", (chunk) => {
    written += chunk.toString()
  })
  const transport = createHarvesterConsoleTransport({
    output,
    color: false,
  })
  const cases = [
    {
      strategyId: "CG_coinGrabber",
      marker: "🟡 [CG]",
    },
    {
      strategyId: "GC-aggressive",
      marker: "🟠 [GC-A]",
    },
    {
      strategyId: "legacy-position-reducer",
      marker: "🟣 [LPR]",
    },
  ]

  for (const { strategyId } of cases) {
    transport.write({
      timestamp: "2026-12-26T00:00:00.000Z",
      level: "info",
      data: {
        orderLifecycle: true,
        strategyId,
        lifecycleStatus: "FILLED",
        brokerOrderId: `broker-${strategyId}`,
        symbol: "DOGEUSDT",
        side: "SELL",
        quantity: "1",
        price: "0.1",
      },
    })
  }

  const lines = written.trim().split("\n")
  assert.equal(lines.length, cases.length)
  for (const { marker } of cases) {
    assert.ok(
      lines.some((line) => line.includes(`${marker} FILLED`)),
      `The console must render ${marker} immediately after its strategy icon without inferring ownership from DOGEUSDT.`,
    )
  }
  output.destroy()
})

test("renders an explicit unresolved strategy marker for unowned order lifecycle logs", () => {
  const output = new PassThrough()
  let written = ""
  output.on("data", (chunk) => {
    written += chunk.toString()
  })
  const transport = createHarvesterConsoleTransport({
    output,
    color: false,
  })

  transport.write({
    timestamp: "2026-12-26T00:00:00.000Z",
    level: "info",
    data: {
      orderLifecycle: true,
      strategyId: null,
      strategyOwnershipStatus: "UNRESOLVED",
      lifecycleStatus: "CANCELLED",
      brokerOrderId: "broker-unowned",
      symbol: "ARBUSDT",
      side: "SELL",
      quantity: "1",
      price: "0.1",
    },
  })

  assert.match(written, /⚪ \[STRATEGY UNRESOLVED\] CANCELLED/)
  output.destroy()
})

