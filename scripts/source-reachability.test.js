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

const dashboardRequire = createRequire(new URL("../apps/dashboard/package.json", import.meta.url))
const typescript = dashboardRequire("typescript")

function writeFixtureFile({ root, path, content }) {
  const absolutePath = join(root, ...path.split("/"))
  mkdirSync(dirname(absolutePath), { recursive: true })
  writeFileSync(absolutePath, content)
}

function createFixture() {
  const root = mkdtempSync(join(tmpdir(), "coinzilla-reachability-"))
  const files = {
    "package.json": JSON.stringify({
      scripts: {
        audit: "node scripts/audit.js",
      },
    }),
    "apps/dashboard/package.json": JSON.stringify({
      name: "@coinzilla/dashboard",
      scripts: {
        build: "ng build",
      },
    }),
    "apps/dashboard/angular.json": JSON.stringify({
      projects: {
        dashboard: {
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
    "apps/dashboard/src/main.ts": [
      'import { start } from "./app.js"',
      "start()",
      "",
    ].join("\n"),
    "apps/dashboard/src/app.js": [
      'import { utility } from "@coinzilla/utils"',
      'import { event } from "@coinzilla/events"',
      'import { feature } from "@coinzilla/events/feature"',
      "const loader = (name) => import(name)",
      'const loadLazy = () => import("./lazy.js")',
      "export function start() { return utility() && event() && feature() && loadLazy() }",
      "",
    ].join("\n"),
    "apps/dashboard/src/unused.ts": "export const unused = true\n",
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
    "packages/utils/src/index.js": "export function utility() { return true }\n",
    "scripts/audit.js": "process.exitCode = 0\n",
    "scripts/ci-only.js": "process.exitCode = 0\n",
    ".github/workflows/quality.yml": "name: quality\njobs:\n  test:\n    steps:\n      - run: node scripts/ci-only.js\n",
  }

  for (const [path, content] of Object.entries(files)) {
    writeFixtureFile({
      root,
      path,
      content,
    })
  }

  return root
}

test("discovers app, package, root CLI and workflow entry points and traces TypeScript and workspace imports", () => {
  const repositoryRoot = createFixture()

  try {
    const report = createSourceReachabilityReport({
      repositoryRoot,
      typescript,
    })

    assert.equal(report.mode, "report-only")
    assert.ok(report.testConsumerCount > 0)
    assert.ok(report.entryPoints.some(({ file }) => file === "apps/dashboard/src/main.ts"))
    assert.ok(report.entryPoints.some(({ file }) => file === "packages/utils/src/index.js"))
    assert.ok(report.entryPoints.some(({ file }) => file === "packages/events/src/index.js"))
    assert.ok(report.entryPoints.some(({ file }) => file === "packages/events/src/feature.js"))
    assert.ok(report.entryPoints.some(({ file, kind }) => (
      file === "packages/events/scripts/events-cli.js" && kind === "package-bin"
    )))
    assert.ok(report.entryPoints.some(({ kind, source }) => (
      kind === "workflow-command" && source === ".github/workflows/quality.yml"
    )))
    assert.ok(report.entryPoints.some(({ file }) => file === "scripts/audit.js"))
    assert.ok(report.entryPoints.some(({ file }) => file === "apps/harvester/scripts/cli.js"))
    assert.ok(report.entryPoints.some(({ file }) => file === "scripts/ci-only.js"))
    assert.ok(report.reachableModules.includes("apps/dashboard/src/app.js"))
    assert.ok(report.reachableModules.includes("packages/utils/src/index.js"))
    assert.ok(report.reachableModules.includes("packages/events/src/index.js"))
    assert.ok(report.reachableModules.includes("apps/dashboard/src/lazy.js"))
    assert.ok(report.reachablePaths["apps/dashboard/src/app.js"].includes("apps/dashboard/src/main.ts"))
    assert.ok(report.entryPoints.some(({ kind, source }) => (
      kind === "package-script-command" && source.endsWith("apps/dashboard/package.json#scripts.build")
    )))
    assert.ok(report.unreachableCandidates.includes("apps/dashboard/src/unused.ts"))
    assert.ok(!report.unusedNamedExportCandidates.some(({ file, name }) => (
      file === "apps/dashboard/src/unused.ts" && name === "unused"
    )))
  } finally {
    rmSync(repositoryRoot, {
      recursive: true,
      force: true,
    })
  }
})

test("surfaces computed dynamic loading as uncertainty and never promotes it to a deletion", () => {
  const repositoryRoot = createFixture()

  try {
    const report = createSourceReachabilityReport({
      repositoryRoot,
      typescript,
    })
    assert.ok(report.uncertainties.some(({ file, kind }) => (
      file === "apps/dashboard/src/app.js" && kind === "computed-dynamic-import"
    )))
    assert.equal(report.mode, "report-only")
    assert.ok(Array.isArray(report.unreachableCandidates))
    assert.ok(report.uncertainties.some(({ file, kind }) => (
      file === "apps/dashboard/src/unused.ts" && kind === "computed-dynamic-import"
    )))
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
