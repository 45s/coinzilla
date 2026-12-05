import { provideHttpClient, withFetch } from "@angular/common/http"
import { TestBed } from "@angular/core/testing"
import { spawn, type ChildProcess } from "node:child_process"
import process from "node:process"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  SCENARIO_RUNNER_API_BASE_URL,
  ScenarioRunnerApi,
} from "./api"
import {
  createScenarioRunnerApplication,
  type ScenarioProfileComparisonProgress,
} from "./application"

let serverProcess: ChildProcess | null = null
let serverError = ""
let api: ScenarioRunnerApi
let application: ReturnType<typeof createScenarioRunnerApplication>

function waitForServerPort({ child }: { readonly child: ChildProcess }): Promise<number> {
  return new Promise((resolvePort, reject) => {
    let output = ""
    const timeout = setTimeout(() => {
      reject(new Error("DSR integration server did not start. " + serverError))
    }, 15_000)
    child.stdout?.on("data", (chunk) => {
      output += String(chunk)
      const match = output.match(/DSR_TEST_SERVER_READY ([0-9]+)/)
      if (match) {
        clearTimeout(timeout)
        resolvePort(Number(match[1]))
      }
    })
    child.stderr?.on("data", (chunk) => {
      serverError += String(chunk)
    })
    child.once("exit", (code) => {
      clearTimeout(timeout)
      reject(new Error("DSR integration server exited with code " + code + ". " + serverError))
    })
  })
}

async function stopIntegrationServer() {
  if (!serverProcess || serverProcess.exitCode !== null || serverProcess.signalCode !== null) {
    return
  }
  const child = serverProcess
  const exited = new Promise((resolveExit) => child.once("exit", resolveExit))
  child.kill(process.platform === "win32" ? "SIGINT" : "SIGTERM")
  await Promise.race([
    exited,
    new Promise((resolveTimeout) => setTimeout(resolveTimeout, 5_000)),
  ])
}

describe("Dashboard Scenario Runner HTTP integration", () => {
  beforeAll(async () => {
    const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../../..")
    const harvesterDirectory = resolve(repositoryRoot, "apps/harvester")
    const serverScript = resolve(
      harvesterDirectory,
      "test/support/start-dsr-integration-server.js",
    )
    serverProcess = spawn(process.execPath, [serverScript], {
      cwd: harvesterDirectory,
      stdio: ["ignore", "pipe", "pipe"],
    })
    const port = await waitForServerPort({
      child: serverProcess,
    })
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withFetch()),
        {
          provide: SCENARIO_RUNNER_API_BASE_URL,
          useValue: "http://127.0.0.1:" + port + "/api/v1/scenario-runner",
        },
      ],
    })
    api = TestBed.inject(ScenarioRunnerApi)
    application = createScenarioRunnerApplication({
      gateway: api,
    })
  }, 30_000)

  afterAll(async () => {
    await stopIntegrationServer()
    await TestBed.resetTestingModule()
  })

  it("executes the Dashboard application workflow against the real Harvester process API", async () => {
    const catalogue = await application.loadCatalog()
    const scenario = catalogue.find((item) => item.id === "RS-RUNTIME-GRAPH-001")
    expect(scenario?.executable).toBe(true)
    expect(scenario?.graph).toBeDefined()
    if (!scenario) {
      throw new Error("The registered DSR graph scenario is missing from the live catalogue.")
    }
    const inputJson = JSON.stringify(scenario.defaultInput)
    let session = await application.createGraphSession({
      catalogKey: scenario.catalogKey,
      inputJson,
    })
    expect(session.status).toBe("READY")

    const firstStep = await application.executeGraphStep({
      catalogKey: scenario.catalogKey,
      inputJson,
      session,
      transitionId: "observe-market",
      eventJson: '{"price":"3"}',
    })
    session = firstStep.session
    expect(session.status).toBe("PAUSED")
    expect(session.currentNodeId).toBe("market-observed")
    expect(firstStep.runSnapshot?.run.status).toBe("Completed")

    const firstProfile = await api.saveProfile({
      name: "Market observed",
      registrationId: scenario.registrationId,
      scenarioId: scenario.id,
      input: scenario.defaultInput,
      replaySequence: session.replaySequence,
    })
    const secondStep = await application.executeGraphStep({
      catalogKey: scenario.catalogKey,
      inputJson,
      session,
      transitionId: "submit-buy",
      eventJson: '{"price":"2"}',
    })
    session = secondStep.session
    expect(session.status).toBe("COMPLETED")
    expect(session.currentNodeId).toBe("buy-submitted")
    const secondProfile = await api.saveProfile({
      name: "Buy submitted",
      registrationId: scenario.registrationId,
      scenarioId: scenario.id,
      input: scenario.defaultInput,
      replaySequence: session.replaySequence,
    })

    const profiles = await api.listProfiles()
    expect(profiles.map((profile) => profile.name).sort()).toEqual(["Buy submitted", "Market observed"])
    const progress: ScenarioProfileComparisonProgress[] = []
    const batch = await application.compareSavedProfiles({
      catalogKey: scenario.catalogKey,
      profileIds: [firstProfile.profileId, secondProfile.profileId],
      onProgress: (item) => progress.push(item),
    })
    expect(batch).toHaveLength(2)
    expect(batch.every((item) => item.run?.status === "Completed")).toBe(true)
    expect(progress.map((item) => item.phase)).toEqual([
      "RUNNING",
      "COMPLETED",
      "RUNNING",
      "COMPLETED",
    ])

    const inspectedRun = batch[0].run
    expect(inspectedRun).toBeTruthy()
    if (!inspectedRun) {
      throw new Error("The first batch run did not return run evidence.")
    }
    const fullRun = await api.getRun(inspectedRun.runId)
    expect(fullRun.sourceRevision).toBeTruthy()
    expect(fullRun.output).toBeDefined()
    expect(fullRun.runId).toBe(inspectedRun.runId)

    const replayedSession = await application.executeGraphStep({
      catalogKey: scenario.catalogKey,
      inputJson,
      session: null,
      profileId: firstProfile.profileId,
      replaySequence: firstProfile.replaySequence,
      transitionId: "submit-buy",
      eventJson: '{"price":"2"}',
    })
    expect(replayedSession.session.status).toBe("COMPLETED")
    const resetSession = await api.resetSession(replayedSession.session.sessionId)
    expect(resetSession.status).toBe("READY")
    await api.deleteSession(replayedSession.session.sessionId)
    await api.deleteSession(session.sessionId)
    await api.deleteProfile(firstProfile.profileId)
    await api.deleteProfile(secondProfile.profileId)
  })
})
