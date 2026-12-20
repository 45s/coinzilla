import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import test from "node:test"

const scriptDirectory = dirname(fileURLToPath(import.meta.url))
const packageRoot = resolve(scriptDirectory, "..")
const repositoryRoot = resolve(packageRoot, "../../")
const packageManifest = JSON.parse(readFileSync(resolve(packageRoot, "package.json"), "utf8"))
const commands = [
  {
    name: "youtube-manager:backup",
    filename: "youtube-manager-backup.js",
  },
  {
    name: "youtube-manager:restore",
    filename: "youtube-manager-restore.js",
  },
]

for (const command of commands) {
  test(`${command.name} prints exact-checkout identity before work and supports side-effect-free --version`, () => {
    const result = spawnSync(
      process.execPath,
      [resolve(scriptDirectory, command.filename), "--version"],
      {
        cwd: repositoryRoot,
        env: {
          PATH: process.env.PATH,
          ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
        },
        encoding: "utf8",
      },
    )

    assert.equal(result.status, 0, result.stderr || "The --version command must exit successfully.")
    assert.equal(result.stderr, "", "The --version command must not emit errors or attempt operational work.")
    assert.match(
      result.stdout,
      new RegExp(`^@coinzilla/harvester ${command.name} v[^\\s]+ \\| commit (?:[a-f0-9]{40}|unknown) \\| worktree (?:clean|dirty|unknown) \\| Node v[^\\s]+\\n$`),
      "The first and only version output must identify package, command, full checkout revision, worktree state and Node runtime.",
    )
  })
}

test("package commands defer .env loading until after the source identity banner", () => {
  assert.equal(
    packageManifest.scripts["youtube-manager:backup"],
    "node scripts/youtube-manager-backup.js",
    "The backup package command must not preload credentials before the executable can print identity.",
  )
  assert.equal(
    packageManifest.scripts["youtube-manager:restore"],
    "node scripts/youtube-manager-restore.js",
    "The restore package command must not preload credentials before the executable can print identity.",
  )
})
