import assert from "node:assert/strict"
import { createRequire } from "node:module"
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { dirname, join } from "node:path"
import { tmpdir } from "node:os"
import test from "node:test"

import { createSourceReachabilityReport } from "./source-reachability.js"

const system UIRequire = createRequire(new URL("../apps/system-ui/package.json", import.meta.url))
const typescript = system UIRequire("typescript")

function writeFixtureFile({ root, path, content }) {
  const absolutePath = join(root, ...path.split("/"))
  mkdirSync(dirname(absolutePath), { recursive: true })
  writeFileSync(absolutePath, content)
}

function createRootFixtureFiles() {
  return {
    "package.json": JSON.stringify({
      scripts: {
        audit: "node scripts/audit.js",
      },
    }),
    "scripts/audit.js": [
      "export function runAudit() { return true }",
      "runAudit()",
      "",
    ].join("\n"),
    "scripts/ci-only.js": "process.exitCode = 0\n",
  }
}

function createSystem UIFixtureFiles() {
  return {
    "apps/system-ui/package.json": JSON.stringify({
      name: "@coinzilla/system-ui",
      scripts: {
        build: "ng build",
      },
    }),
    "apps/system-ui/angular.json": JSON.stringify({
      projects: {
        system UI: {
          architect: {
            build: {
              options: {
                browser: "src/main.ts",
              },
            },
          },
        },
      },
    }),
    "apps/system-ui/src/main.ts": [
      'import { start } from "./app.js"',
      'import { appConfig } from "./app/app.config"',
      'import { JsonTreeComponent } from "./app/features/scenario-runner/json-tree.component"',
      'import { typescriptWorkerUrl } from "./typescript-worker-launcher"',
      "start()",
      "void appConfig",
      "void JsonTreeComponent",
      "void typescriptWorkerUrl",
      "",
    ].join("\n"),
    "apps/system-ui/src/app.js": [
      'import { utility } from "@coinzilla/utils"',
      'import { event } from "@coinzilla/events"',
      'import { feature } from "@coinzilla/events/feature"',
      'import { strategyRegistry } from "./strategy-registry.js"',
      'import { pluginRegistry } from "./plugin-registry.js"',
      'import { loadLegacyPlugin } from "./legacy-loader.js"',
      'import { workerPath } from "./worker-launcher.js"',
      "/** @param {import('./jsdoc-types.js').RuntimeType} value */",
      "export function useRuntimeType(value) { return value }",
      "const plugins = import.meta.glob(\"./plugins/*.js\")",
      "const loader = (name) => import(name)",
      'const loadLazy = () => import("./lazy.js")',
      "export function start() { return utility() && event() && feature() && strategyRegistry.size && pluginRegistry.size && Object.keys(plugins).length && loadLegacyPlugin() && loadLazy() && workerPath.length }",
      "",
    ].join("\n"),

  }
}

function createSystem UIRuntimeFixtureFiles() {
  return {
    "apps/system-ui/src/app/app.config.ts": "export const appConfig = Object.freeze({})\n",
    "apps/system-ui/src/app/features/scenario-runner/json-tree.component.ts": "export class JsonTreeComponent {}\n",
    "apps/system-ui/src/jsdoc-types.js": "export class RuntimeType {}\n",
    "apps/system-ui/src/worker-launcher.js": [
      'export const workerPath = new URL("./scenario-worker.js", import.meta.url).href',
      "",
    ].join("\n"),
    "apps/system-ui/src/scenario-worker.js": "export const scenarioWorkerReady = true\n",
    "apps/system-ui/src/typescript-worker-launcher.ts": [
      'export const typescriptWorkerUrl = new URL("./typescript-worker.ts", import.meta.url)',
      "",
    ].join("\n"),
    "apps/system-ui/src/typescript-worker.ts": "export const typescriptWorkerReady = true\n",
    "apps/system-ui/src/lazy.js": "export const lazy = true\n",
    "apps/system-ui/src/legacy-loader.js": [
      'const legacyPlugin = require("./legacy-plugin.js")',
      "export function loadLegacyPlugin() { return legacyPlugin.legacyPlugin() }",
      "",
    ].join("\n"),
    "apps/system-ui/src/legacy-plugin.js": "export const legacyPlugin = () => true\n",
    "apps/system-ui/src/unused.ts": [
      "export const unused = true",
      "const load = (name: string) => import(name)",
      'const remoteUrl = new URL("https://example.com/worker.js")',
      "",
    ].join("\n"),
    "apps/system-ui/src/unused.test.js": [
      'import { unused } from "./unused.ts"',
      "void unused",
      "",
    ].join("\n"),
  }
}

function createRegistryFixtureFiles() {
  return {
    "apps/system-ui/src/strategy-registry.js": [
      'import { conservative } from "./strategies/conservative.js"',
      'import { recoverySeller } from "./strategies/recovery-seller.js"',
      'export const strategyRegistry = new Map([["conservative", conservative], ["recoverySeller", recoverySeller]])',
      "",
    ].join("\n"),
    "apps/system-ui/src/strategies/conservative.js": "export const conservative = () => true\n",
    "apps/system-ui/src/strategies/recovery-seller.js": "export const recoverySeller = () => true\n",
    "apps/system-ui/src/plugin-registry.js": [
      'import { binance } from "./plugins/binance.js"',
      'import { bitunix } from "./plugins/bitunix.js"',
      'export const pluginRegistry = new Map([["binance", binance], ["bitunix", bitunix]])',
      "",
    ].join("\n"),
    "apps/system-ui/src/plugins/binance.js": "export const binance = () => true\n",
    "apps/system-ui/src/plugins/bitunix.js": "export const bitunix = () => true\n",
  }
}
function createWorkspacePackageFixtureFiles() {
  return {
    "apps/harvester/package.json": JSON.stringify({
      name: "@coinzilla/harvester",
      scripts: {
        cli: "node scripts/cli.js",
      },
    }),
    "apps/harvester/scripts/cli.js": "process.exitCode = 0\n",
    "packages/utils/package.json": JSON.stringify({
      name: "@coinzilla/utils",
      main: "src/index.js",
    }),
    "packages/utils/src/index.js": [
      "export function utility() { return true }",
      'export * from "./public-api.js"',
      "",
    ].join("\n"),
    "packages/utils/src/public-api.js": "export const externalApi = true\n",
    "packages/events/package.json": JSON.stringify({
      name: "@coinzilla/events",
      exports: {
        ".": {
          import: "./src/index.js",
          default: "./src/index.js",
        },
        "./feature": "./src/feature.js",
      },
      bin: {
        "events-cli": "./scripts/events-cli.js",
      },
    }),
    "packages/events/src/index.js": "export function event() { return true }\n",
    "packages/events/src/feature.js": "export function feature() { return true }\n",
    "packages/events/scripts/events-cli.js": "process.exitCode = 0\n",
  }
}

function createWorkflowFixtureFiles() {
  return {
    ".github/workflows/quality.yml": [
      "name: quality",
      "jobs:",
      "  test:",
      "    steps:",
      "      - run: node scripts/ci-only.js",
      "",
    ].join("\n"),
  }
}

function createFixtureFiles() {
  return {
    ...createRootFixtureFiles(),
    ...createSystem UIFixtureFiles(),
    ...createSystem UIRuntimeFixtureFiles(),
    ...createRegistryFixtureFiles(),
    ...createWorkspacePackageFixtureFiles(),
    ...createWorkflowFixtureFiles(),
  }
}

function createFixture() {
  const root = mkdtempSync(join(tmpdir(), "coinzilla-reachability-"))
  const files = createFixtureFiles()
  for (const [path, content] of Object.entries(files)) {
    writeFixtureFile({
      root,
      path,
      content,
    })
  }
  return root
}

function assertDiscoveredEntryPoints({ report }) {
  assert.ok(report.entryPoints.some(({ file }) => file === "apps/system-ui/src/main.ts"))
  assert.ok(report.entryPoints.some(({ file }) => file === "packages/utils/src/index.js"))
  assert.ok(report.entryPoints.some(({ file }) => file === "packages/events/src/index.js"))
  assert.ok(report.entryPoints.some(({ file }) => file === "packages/events/src/feature.js"))
  assert.ok(report.entryPoints.some(({ file, kind }) => (
    file === "packages/events/scripts/events-cli.js" && kind === "package-bin"
  )))
  assert.ok(report.entryPoints.some(({ file }) => file === "scripts/audit.js"))
  assert.ok(report.entryPoints.some(({ file }) => file === "apps/harvester/scripts/cli.js"))
  assert.ok(report.entryPoints.some(({ file }) => file === "scripts/ci-only.js"))
  assert.ok(report.entryPoints.some(({ kind, source }) => (
    kind === "workflow-command" && source === ".github/workflows/quality.yml"
  )))
  assert.ok(report.entryPoints.some(({ kind, source }) => (
    kind === "package-script-command" && source.endsWith("apps/system-ui/package.json#scripts.build")
  )))
}

function assertReachableRegistries({ report }) {
  for (const file of [
    "apps/system-ui/src/app.js",
    "apps/system-ui/src/lazy.js",
    "apps/system-ui/src/legacy-loader.js",
    "apps/system-ui/src/legacy-plugin.js",
    "apps/system-ui/src/strategy-registry.js",
    "apps/system-ui/src/strategies/conservative.js",
    "apps/system-ui/src/strategies/recovery-seller.js",
    "apps/system-ui/src/plugin-registry.js",
    "apps/system-ui/src/plugins/binance.js",
    "apps/system-ui/src/plugins/bitunix.js",
    "apps/system-ui/src/app/app.config.ts",
    "apps/system-ui/src/app/features/scenario-runner/json-tree.component.ts",
    "apps/system-ui/src/worker-launcher.js",
    "apps/system-ui/src/scenario-worker.js",
    "apps/system-ui/src/jsdoc-types.js",
    "apps/system-ui/src/typescript-worker-launcher.ts",
    "apps/system-ui/src/typescript-worker.ts",
    "packages/utils/src/index.js",
    "packages/utils/src/public-api.js",
    "packages/events/src/index.js",
    "packages/events/src/feature.js",
  ]) {
    assert.ok(report.reachableModules.includes(file), `Expected ${file} to be reachable`)
  }
  assert.ok(report.reachablePaths["apps/system-ui/src/app.js"].includes("apps/system-ui/src/main.ts"))
  assert.ok(report.uncertainties.some(({ file, kind }) => (
    file === "apps/system-ui/src/app.js" && kind === "bundler-glob-loading"
  )))
  assert.ok(!report.unusedNamedExportCandidates.some(({ file }) => (
    file === "apps/system-ui/src/lazy.js" || file === "apps/system-ui/src/legacy-plugin.js" ||
    file === "apps/system-ui/src/app/app.config.ts" ||
    file === "apps/system-ui/src/app/features/scenario-runner/json-tree.component.ts" ||
    file === "apps/system-ui/src/jsdoc-types.js" ||
    file === "packages/utils/src/public-api.js"
  )))
}

test("discovers app, package, CLI, binary and workflow entry points and traces TypeScript and workspace imports", () => {
  const repositoryRoot = createFixture()

  try {
    const report = createSourceReachabilityReport({
      repositoryRoot,
      typescript,
    })
    assert.equal(report.mode, "report-only")
    assert.ok(report.testConsumerCount > 0)
    assertDiscoveredEntryPoints({ report })
    assertReachableRegistries({ report })
    assert.ok(!report.unusedNamedExportCandidates.some(({ file, name }) => (
      file === "scripts/audit.js" && name === "runAudit"
    )))
    assert.ok(report.unreachableCandidates.includes("apps/system-ui/src/unused.ts"))
    assert.ok(!report.unusedNamedExportCandidates.some(({ file, name }) => (
      file === "apps/system-ui/src/unused.ts" && name === "unused"
    )))
  } finally {
    rmSync(repositoryRoot, {
      recursive: true,
      force: true,
    })
  }
})
test("surfaces computed JavaScript and TypeScript loading as uncertainty, not deletion proof", () => {
  const repositoryRoot = createFixture()

  try {
    const report = createSourceReachabilityReport({
      repositoryRoot,
      typescript,
    })
    assert.ok(report.uncertainties.some(({ file, kind }) => (
      file === "apps/system-ui/src/app.js" && kind === "computed-dynamic-import"
    )))
    assert.ok(report.uncertainties.some(({ file, kind }) => (
      file === "apps/system-ui/src/unused.ts" && kind === "computed-dynamic-import"
    )))
    assert.equal(report.mode, "report-only")
    assert.ok(Array.isArray(report.unreachableCandidates))
  } finally {
    rmSync(repositoryRoot, {
      recursive: true,
      force: true,
    })
  }
})

test("does not classify a package public entry point as unreachable", () => {
  const repositoryRoot = createFixture()

  try {
    const report = createSourceReachabilityReport({
      repositoryRoot,
      typescript,
    })
    assert.ok(report.reachableModules.includes("packages/utils/src/index.js"))
    assert.ok(!report.unreachableCandidates.includes("packages/utils/src/index.js"))
  } finally {
    rmSync(repositoryRoot, {
      recursive: true,
      force: true,
    })
  }
})
