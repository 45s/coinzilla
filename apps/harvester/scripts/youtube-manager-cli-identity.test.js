import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import test from "node:test"

const scriptDirectory = dirname(fileURLToPath(import.meta.url))
const repositoryRoot = resolve(scriptDirectory, "../../..")
const commands = [
  { name: "youtube-manager:backup", filename: "youtube-manager-backup.js" },
  { name: "youtube-manager:restore", filename: "youtube-manager-restore.js" },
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
