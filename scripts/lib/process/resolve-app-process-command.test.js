import assert from "node:assert/strict"
import test from "node:test"

import { resolveAppProcessCommand } from "./resolve-app-process-command.js"

test("invokes the pnpm JavaScript CLI directly on Windows", () => {
  const nodeExecutable = "C:\\Program Files\\nodejs\\node.exe"
  const packageManagerScript = "C:\\Users\\operator\\AppData\\Local\\pnpm\\pnpm.cjs"
  const packageManagerArguments = ["--filter", "@coinzilla/harvester", "dev"]

  const command = resolveAppProcessCommand({
    platform: "win32",
    nodeExecutable,
    packageManagerScript,
    packageManagerArguments,
  })

  assert.equal(
    command.command,
    nodeExecutable,
    "Windows must start the package-manager JavaScript CLI with the current Node executable, not pnpm.cmd or cmd.exe.",
  )
  assert.deepEqual(
    command.args,
    [packageManagerScript, ...packageManagerArguments],
    "The pnpm CLI path must precede the original workspace arguments without changing their order or values.",
  )
  assert.equal(
    command.shell,
    false,
    "Windows app supervision must not create a CMD shell or batch-job prompt.",
  )
})

test("fails explicitly when Windows has no pnpm JavaScript CLI path", () => {
  assert.throws(
    () => resolveAppProcessCommand({
      platform: "win32",
      nodeExecutable: "node.exe",
      packageManagerScript: undefined,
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
    packageManagerScript: "/usr/local/lib/node_modules/pnpm/bin/pnpm.cjs",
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

test("pnpm script exposes a JavaScript CLI path for Windows root launches", {
  skip: process.platform !== "win32",
}, () => {
  assert.equal(
    typeof process.env.npm_execpath,
    "string",
    "A pnpm script on Windows must expose npm_execpath so the root launcher can bypass pnpm.cmd.",
  )
  assert.match(
    process.env.npm_execpath,
    /\\.(?:cjs|js)$/i,
    "npm_execpath must identify the pnpm JavaScript CLI rather than a Windows batch wrapper.",
  )
})
