import assert from "node:assert/strict"
import test from "node:test"

import { resolveAppProcessCommand } from "./resolve-app-process-command.js"

test("invokes the pnpm JavaScript CLI directly on Windows", () => {
  const nodeExecutable = "C:\\Program Files\\nodejs\\node.exe"
  const packageManagerPath = "C:\\Users\\operator\\AppData\\Local\\pnpm\\pnpm.cjs"
  const packageManagerArguments = ["--filter", "@coinzilla/harvester", "dev"]

  const command = resolveAppProcessCommand({
    platform: "win32",
    nodeExecutable,
    packageManagerPath,
    packageManagerArguments,
  })

  assert.equal(
    command.command,
    nodeExecutable,
    "Windows must start the package-manager JavaScript CLI with the current Node executable, not pnpm.cmd or cmd.exe.",
  )
  assert.deepEqual(
    command.args,
    [packageManagerPath, ...packageManagerArguments],
    "The pnpm CLI path must precede the original workspace arguments without changing their order or values.",
  )
  assert.equal(
    command.shell,
    false,
    "Windows app supervision must not create a CMD shell or batch-job prompt.",
  )
})

test("invokes the native pnpm executable directly on Windows", () => {
  const packageManagerExecutable = "C:\\Users\\runneradmin\\setup-pnpm\\pnpm.exe"
  const packageManagerArguments = ["--filter", "@coinzilla/harvester", "dev"]

  const command = resolveAppProcessCommand({
    platform: "win32",
    nodeExecutable: "C:\\Program Files\\nodejs\\node.exe",
    packageManagerPath: packageManagerExecutable,
    packageManagerArguments,
  })

  assert.equal(
    command.command,
    packageManagerExecutable,
    "When npm_execpath is a native pnpm.exe, Windows must execute it directly rather than pass it to Node or a command shell.",
  )
  assert.deepEqual(
    command.args,
    packageManagerArguments,
    "Direct pnpm.exe invocation must preserve every original workspace argument.",
  )
  assert.equal(
    command.shell,
    false,
    "A native pnpm executable must run without an intermediate CMD shell.",
  )
})

test("rejects Windows batch-script package-manager shims", () => {
  assert.throws(
    () => resolveAppProcessCommand({
      platform: "win32",
      nodeExecutable: "C:\\Program Files\\nodejs\\node.exe",
      packageManagerPath: "C:\\Users\\operator\\pnpm.cmd",
      packageManagerArguments: ["--filter", "@coinzilla/harvester", "dev"],
    }),
    /batch|direct executable|JavaScript CLI/i,
    "The root launcher must reject batch shims instead of recreating the interactive CMD shutdown prompt.",
  )
})

test("fails explicitly when Windows has no pnpm JavaScript CLI path", () => {
  assert.throws(
    () => resolveAppProcessCommand({
      platform: "win32",
      nodeExecutable: "node.exe",
      packageManagerPath: undefined,
      packageManagerArguments: ["--filter", "@coinzilla/harvester", "dev"],
    }),
    /npm_execpath/,
    "A Windows launch without npm_execpath must fail with an actionable explanation instead of falling back to pnpm.cmd.",
  )
})

test("keeps POSIX app launches on pnpm without a shell wrapper", () => {
  const packageManagerArguments = ["--filter", "@coinzilla/dashboard", "start"]

  const command = resolveAppProcessCommand({
    platform: "linux",
    nodeExecutable: "/usr/bin/node",
    packageManagerPath: "/usr/local/lib/node_modules/pnpm/bin/pnpm.cjs",
    packageManagerArguments,
  })

  assert.equal(
    command.command,
    "pnpm",
    "POSIX launches must keep using the pnpm executable available on PATH.",
  )
  assert.deepEqual(
    command.args,
    packageManagerArguments,
    "POSIX workspace arguments must remain unchanged.",
  )
  assert.equal(
    command.shell,
    false,
    "POSIX app launches must continue without an intermediate shell.",
  )
})

test("pnpm script exposes a direct executable path for Windows root launches", {
  skip: process.platform !== "win32",
}, () => {
  assert.equal(
    typeof process.env.npm_execpath,
    "string",
    "A pnpm script on Windows must expose npm_execpath so the root launcher can bypass pnpm.cmd.",
  )
  assert.match(
    process.env.npm_execpath,
    /\.(?:cjs|mjs|js|exe)$/i,
    "npm_execpath must identify a directly executable pnpm binary or JavaScript CLI rather than a Windows batch wrapper.",
  )
  assert.doesNotMatch(
    process.env.npm_execpath,
    /\.(?:cmd|bat)$/i,
    "pnpm must not expose a batch wrapper as the executable used by the root process supervisor.",
  )
})

test("rejects Windows batch-file package-manager shims", () => {
  assert.throws(
    () => resolveAppProcessCommand({
      platform: "win32",
      nodeExecutable: "C:\\Program Files\\nodejs\\node.exe",
      packageManagerPath: "C:\\Users\\operator\\pnpm.bat",
      packageManagerArguments: ["--filter", "@coinzilla/harvester", "dev"],
    }),
    /batch|direct executable|JavaScript CLI/i,
    "The root launcher must reject .bat shims as well as .cmd shims.",
  )
})
