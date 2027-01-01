import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const launcherPath = fileURLToPath(new URL("./run-apps.js", import.meta.url))
const fakePackageManagerSource = `process.stdout.write("fake-pnpm " + process.argv.slice(2).join(" ") + "\\n"); setTimeout(() => process.exit(0), 100)\n`

function createFakePackageManagerEnvironment({ directory } = {}) {
  const javascriptCliPath = join(directory, "fake-pnpm.js")
  const executablePath = join(directory, "pnpm")
  writeFileSync(javascriptCliPath, fakePackageManagerSource)
  writeFileSync(executablePath, `#!/usr/bin/env node\n${fakePackageManagerSource}`)
  if (process.platform !== "win32") {
    chmodSync(executablePath, 0o755)
  }

  const env = {
    ...process.env,
    SYSTEM_UI_ENABLED: "false",
  }
  if (process.platform === "win32") {
    env.npm_execpath = javascriptCliPath
  } else {
    env.PATH = `${directory}${delimiter}${process.env.PATH ?? ""}`
  }
  return env
}

function runLauncher({ requested, env } = {}) {
  return spawnSync(process.execPath, [launcherPath, requested], {
    encoding: "utf8",
    env,
    timeout: 15_000,
  })
}

test("SYSTEM_UI_ENABLED=false excludes System UI from composite production startup", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "coinzilla-app-launcher-"))
  t.after(() => rmSync(directory, {
    recursive: true,
    force: true,
  }))
  const env = createFakePackageManagerEnvironment({ directory })
  const result = runLauncher({
    requested: "app:prod",
    env,
  })

  assert.equal(result.status, 0, "Harvester must still start when the optional frontend is disabled.")
  assert.match(result.stdout, /System UI startup\/build skipped: SYSTEM_UI_ENABLED=false/,
    "The launcher must explain why System UI was excluded.")
  assert.match(result.stdout, /fake-pnpm --filter @coinzilla\/harvester start/,
    "The Harvester production process must remain selected.")
  assert.doesNotMatch(result.stdout, /@coinzilla\/system-ui/,
    "The disabled System UI build must not be spawned.")
})

test("SYSTEM_UI_ENABLED=false makes explicit System UI production commands a no-op", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "coinzilla-app-launcher-"))
  t.after(() => rmSync(directory, {
    recursive: true,
    force: true,
  }))
  const env = createFakePackageManagerEnvironment({ directory })
  const result = runLauncher({
    requested: "system-ui:prod",
    env,
  })

  assert.equal(result.status, 0, "An intentionally disabled optional build must exit successfully.")
  assert.match(result.stdout, /System UI startup\/build skipped: SYSTEM_UI_ENABLED=false/)
  assert.doesNotMatch(result.stdout, /fake-pnpm/,
    "The root launcher must not invoke the package manager for a disabled frontend.")
})

test("invalid SYSTEM_UI_ENABLED fails before any child process is spawned", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "coinzilla-app-launcher-"))
  t.after(() => rmSync(directory, {
    recursive: true,
    force: true,
  }))
  const env = createFakePackageManagerEnvironment({ directory })
  env.SYSTEM_UI_ENABLED = "yes"
  const result = runLauncher({
    requested: "app:prod",
    env,
  })

  assert.equal(result.status, 1, "Malformed component configuration must fail before startup.")
  assert.match(result.stderr, /SYSTEM_UI_ENABLED.*true.*false/i,
    "The configuration error must name the invalid variable and accepted values.")
  assert.doesNotMatch(result.stdout, /fake-pnpm/,
    "No child process may start after invalid component configuration.")
})
