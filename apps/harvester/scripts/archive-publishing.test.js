import assert from "node:assert/strict"
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { publishHarvesterArchive } from "./archive-publishing.js"

const COMMIT = "a".repeat(40)
const REMOTE = "https://github.com/45s/coinzilla-archive.git"

async function withDirectory(callback) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "harvester-archive-publishing-"))
  try {
    await callback(directory)
  } finally {
    await rm(directory, {
      recursive: true,
      force: true,
    })
  }
}

function createTemporaryDirectoryFactory(root) {
  return (prefix) => mkdtemp(path.join(root, prefix))
}

function createProgressWriter(progress) {
  return (message) => progress.push(message)
}

function hasCommand({ calls, command }) {
  return calls.some((args) => args[0] === command)
}

function findCommand({ calls, command }) {
  return calls.find((args) => args[0] === command)
}

function hasProgressMessage({ progress, fragment }) {
  return progress.some((message) => message.includes(fragment))
}

function createUnexpectedGit(state) {
  return async function unexpectedGit() {
    state.invoked = true
  }
}

function createGitDouble({ archiveName, existing = false, mismatch = false } = {}) {
  const calls = []
  const runGit = async (args) => {
    calls.push([...args])
    if (args[0] === "clone") {
      const checkout = args.at(-1)
      await mkdir(checkout, { recursive: true })
      if (existing) {
        const archive = path.join(checkout, "archives", archiveName)
        await mkdir(archive, { recursive: true })
        const filename = mismatch ? "different.txt" : "evidence.txt"
        await writeFile(path.join(archive, filename), "remote")
      }
      return ""
    }
    if (args[0] === "hash-object") {
      return "same-blob"
    }
    if (args[0] === "rev-parse" && args[1] === "HEAD") {
      return COMMIT
    }
    if (args[0] === "rev-parse" && args[1].startsWith("HEAD:")) {
      return "same-blob"
    }
    if (args[0] === "ls-remote") {
      return `${COMMIT}\trefs/heads/main`
    }
    if (args[0] === "ls-tree") {
      if (mismatch) {
        return `archives/${archiveName}/different.txt`
      }
      if (existing) {
        return `archives/${archiveName}/evidence.txt`
      }
      return ""
    }
    return ""
  }
  return {
    runGit,
    calls,
  }
}

test("publishes a new archive, verifies the remote commit and every blob, and cleans up", async () => {
  await withDirectory(async (root) => {
    const directory = path.join(root, "archive")
    await mkdir(directory)
    await writeFile(path.join(directory, "evidence.txt"), "local")
    const { runGit, calls } = createGitDouble({
      archiveName: "session-1",
    })
    const progress = []
    const result = await publishHarvesterArchive({
      directory,
      archiveName: "session-1",
      remote: REMOTE,
      commitMessage: "chore(archive): add Harvester session session-1",
      runGit,
      createTemporaryDirectory: createTemporaryDirectoryFactory(root),
      onProgress: createProgressWriter(progress),
    })
    assert.deepEqual(result, {
      commit: COMMIT,
      fileCount: 1,
      alreadyPublished: false,
    })
    const clone = findCommand({
      calls,
      command: "clone",
    })
    const checkout = clone.at(-1)
    assert.equal(
      await readFile(path.join(checkout, "archives/session-1/evidence.txt"), "utf8"),
      "local",
    )
    assert.ok(hasCommand({
      calls,
      command: "push",
    }), "new archives must be pushed")
    assert.ok(hasCommand({
      calls,
      command: "hash-object",
    }), "published blobs must be verified")
    assert.ok(
      hasProgressMessage({
        progress,
        fragment: "push finished",
      }),
      "publication progress must be reported",
    )
    await assert.rejects(readFile(path.dirname(checkout)), { code: "ENOENT" })
  })
})

test("accepts an existing archive only when inventory and blobs match", async () => {
  await withDirectory(async (root) => {
    const directory = path.join(root, "archive")
    await mkdir(directory)
    await writeFile(path.join(directory, "evidence.txt"), "local")
    const { runGit, calls } = createGitDouble({
      archiveName: "session-2",
      existing: true,
    })
    const result = await publishHarvesterArchive({
      directory,
      archiveName: "session-2",
      remote: REMOTE,
      commitMessage: "chore(archive): add Harvester session session-2",
      runGit,
      createTemporaryDirectory: createTemporaryDirectoryFactory(root),
    })
    assert.deepEqual(result, {
      commit: COMMIT,
      fileCount: 1,
      alreadyPublished: true,
    })
    assert.equal(hasCommand({
      calls,
      command: "push",
    }), false)
    assert.equal(hasCommand({
      calls,
      command: "commit",
    }), false)
  })
})

test("refuses an existing archive with a different inventory and never pushes", async () => {
  await withDirectory(async (root) => {
    const directory = path.join(root, "archive")
    await mkdir(directory)
    await writeFile(path.join(directory, "evidence.txt"), "local")
    const { runGit, calls } = createGitDouble({
      archiveName: "session-3",
      existing: true,
      mismatch: true,
    })
    await assert.rejects(
      publishHarvesterArchive({
        directory,
        archiveName: "session-3",
        remote: REMOTE,
        commitMessage: "chore(archive): add Harvester session session-3",
        runGit,
        createTemporaryDirectory: createTemporaryDirectoryFactory(root),
      }),
      /different file inventory/,
    )
    assert.equal(hasCommand({
      calls,
      command: "push",
    }), false)
  })
})

test("requires a commit message before starting any Git operation", async () => {
  const state = { invoked: false }
  await assert.rejects(
    publishHarvesterArchive({
      directory: "/unused",
      archiveName: "unused",
      remote: REMOTE,
      runGit: createUnexpectedGit(state),
    }),
    /non-empty commit message/,
  )
  assert.equal(state.invoked, false)
})
