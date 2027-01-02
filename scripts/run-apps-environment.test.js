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

test("SYSTEM_UI_ENABLED=false excludes System UI from composite app startup commands", (t) => {
  for (const [requested, harvesterCommand] of [["app", "dev"], ["app:prod", "start"]]) {
    const directory = mkdtempSync(join(tmpdir(), "coinzilla-app-launcher-"))
    t.after(() => rmSync(directory, {
      recursive: true,
      force: true,
    }))
    const env = createFakePackageManagerEnvironment({ directory })
    const result = runLauncher({
      requested,
      env,
    })

    assert.equal(result.status, 0, `${requested} must still start Harvester when System UI is disabled.`)
    assert.match(result.stdout, /System UI startup\/build skipped: SYSTEM_UI_ENABLED=false/,
      `${requested} must explain why System UI was excluded.`)
    assert.ok(result.stdout.includes(`fake-pnpm --filter @coinzilla/harvester ${harvesterCommand}`),
      `${requested} must keep the matching Harvester process selected.`)
    assert.doesNotMatch(result.stdout, /@coinzilla\/system-ui/,
      `${requested} must not spawn the disabled System UI process/build.`)
  }
})
test("SYSTEM_UI_ENABLED=false makes every explicit System UI alias a no-op", (t) => {
  for (const requested of ["client", "system-ui", "client:prod", "system-ui:prod"]) {
    const directory = mkdtempSync(join(tmpdir(), "coinzilla-app-launcher-"))
    t.after(() => rmSync(directory, {
      recursive: true,
      force: true,
    }))
    const env = createFakePackageManagerEnvironment({ directory })
    const result = runLauncher({
      requested,
      env,
    })

    assert.equal(result.status, 0, `${requested} must exit successfully when System UI is disabled.`)
    assert.match(result.stdout, /System UI startup\/build skipped: SYSTEM_UI_ENABLED=false/)
    assert.doesNotMatch(result.stdout, /fake-pnpm/,
      `${requested} must not invoke the package manager for a disabled frontend.`)
  }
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

test("invalid System UI configuration does not block a Harvester-only launch", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "coinzilla-app-launcher-"))
  t.after(() => rmSync(directory, {
    recursive: true,
    force: true,
  }))
  const env = createFakePackageManagerEnvironment({ directory })
  env.SYSTEM_UI_ENABLED = "not-a-boolean"
  const result = runLauncher({
    requested: "server",
    env,
  })

  assert.equal(result.status, 0, "A frontend-only setting must not block Harvester.")
  assert.match(result.stdout, /fake-pnpm --filter @coinzilla\/harvester dev/)
  assert.doesNotMatch(result.stderr, /SYSTEM_UI_ENABLED/)
})

test("a blank SYSTEM_UI_ENABLED value preserves default frontend startup", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "coinzilla-app-launcher-"))
  t.after(() => rmSync(directory, {
    recursive: true,
    force: true,
  }))
  const env = createFakePackageManagerEnvironment({ directory })
  env.SYSTEM_UI_ENABLED = ""
  const result = runLauncher({
    requested: "system-ui:prod",
    env,
  })

  assert.equal(result.status, 0, "A blank optional setting must preserve the configured default.")
  assert.ok(result.stdout.includes("fake-pnpm --filter @coinzilla/system-ui build"))
  assert.equal(result.stdout.includes("System UI startup/build skipped"), false)
})
test("root launcher loads SYSTEM_UI_ENABLED from the root .env file", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "coinzilla-app-launcher-"))
  t.after(() => rmSync(directory, {
    recursive: true,
    force: true,
  }))
  writeFileSync(join(directory, ".env"), "SYSTEM_UI_ENABLED=false\n")
  const env = createFakePackageManagerEnvironment({ directory })
  delete env.SYSTEM_UI_ENABLED
  const result = spawnSync(process.execPath, [
    "--env-file-if-exists=.env",
    launcherPath,
    "system-ui:prod",
  ], {
    cwd: directory,
    encoding: "utf8",
    env,
    timeout: 15_000,
  })

  assert.equal(result.status, 0, "A root .env file must control frontend selection.")
  assert.match(result.stdout, /System UI startup\/build skipped: SYSTEM_UI_ENABLED=false/)
  assert.doesNotMatch(result.stdout, /fake-pnpm/)
})
