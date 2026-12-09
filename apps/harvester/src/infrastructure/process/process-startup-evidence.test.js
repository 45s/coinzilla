import assert from "node:assert/strict"
import nodeTest from "node:test"
import { HARVESTER_EVENT_NAMES } from "../../application/events/event-names.js"
import {
  createProcessEventPublisher,
  publishProcessStartedEvidence,
  setProcessLoggerContext,
} from "./process-startup-evidence.js"

nodeTest("waits for process-start publication before flushing Journal writes", async () => {
  const calls = []
  let releaseStarted
  const processStartedPublication = new Promise((resolve) => {
    releaseStarted = resolve
  })
  const eventPublisher = createProcessEventPublisher({
    eventBus: {
      publish: () => undefined,
    },
    logger: {},
    journalService: {
      flushWrites: async () => {
        calls.push("flush")
        return {
          ok: true,
          durable: true,
        }
      },
    },
    resources: {
      processStartedPublication,
    },
  })
  const flushing = eventPublisher.flushWrites()
  await Promise.resolve()
  assert.deepEqual(calls, [], "Journal flush must wait for process-start publication.")
  releaseStarted()
  const result = await flushing
  assert.equal(result.ok, true, "The durable Journal write flush must complete.")
  assert.deepEqual(calls, ["flush"])
})

nodeTest("skips process-start evidence when process identity validation failed", async () => {
  const result = await publishProcessStartedEvidence({
    processStartedDataResult: {
      ok: false,
      errors: [new Error("Invalid process identity")],
    },
    resources: {},
  })
  assert.equal(result.ok, true, "Optional process-start evidence must not block startup.")
  assert.equal(result.skipped, true, "Invalid process identity must skip publication.")
})

nodeTest("publishes process-start evidence only after Journal readiness is confirmed", async () => {
  const calls = []
  let resolveReady
  const ready = new Promise((resolve) => {
    resolveReady = resolve
  })
  const publication = publishProcessStartedEvidence({
    processStartedDataResult: {
      ok: true,
      data: {
        processId: "process-1",
      },
    },
    resources: {
      eventPublisher: {
        publish: (event) => {
          calls.push(event)
          return { ok: true }
        },
      },
      journalService: {
        ready,
      },
    },
  })
  await Promise.resolve()
  assert.deepEqual(calls, [], "The process-start event must wait for Journal readiness.")
  resolveReady({
    ok: true,
  })
  const result = await publication
  assert.equal(result.ok, true, "A ready Journal must allow process-start evidence.")
  assert.equal(calls[0].name, HARVESTER_EVENT_NAMES.PROCESS_STARTED)
})

nodeTest("does not let optional logger-context failures block process startup", () => {
  assert.doesNotThrow(() => setProcessLoggerContext({
    processStartedDataResult: {
      ok: true,
      data: {
        processId: "process-1",
      },
    },
    logger: {
      setContext() {
        throw new Error("Logger context unavailable")
      },
      error() {
        throw new Error("Logger error channel unavailable")
      },
    },
  }))
})
