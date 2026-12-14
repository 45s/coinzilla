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
    await rm(directory, { recursive: true, force: true })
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
        await writeFile(path.join(archive, mismatch ? "different.txt" : "evidence.txt"), "remote")
      }
      return ""
    }
    if (args[0] === "hash-object") return "same-blob"
    if (args[0] === "rev-parse" && args[1] === "HEAD") return COMMIT
    if (args[0] === "rev-parse" && args[1].startsWith("HEAD:")) return "same-blob"
    if (args[0] === "ls-remote") return `${COMMIT}\trefs/heads/main`
    if (args[0] === "ls-tree") {
      return mismatch
        ? `archives/${archiveName}/different.txt`
        : existing
          ? `archives/${archiveName}/evidence.txt`
          : ""
    }
    return ""
  }
  return { runGit, calls }
}

test("publishes a new archive, verifies the remote commit and every blob, and cleans up", async () => {
  await withDirectory(async (root) => {
    const directory = path.join(root, "archive")
    await mkdir(directory)
    await writeFile(path.join(directory, "evidence.txt"), "local")
    const { runGit, calls } = createGitDouble({ archiveName: "session-1" })
    const progress = []
    const result = await publishHarvesterArchive({
      directory,
      archiveName: "session-1",
      remote: REMOTE,
      commitMessage: "chore(archive): add Harvester session session-1",
      runGit,
      createTemporaryDirectory: (prefix) => mkdtemp(path.join(root, prefix)),
      onProgress: (message) => progress.push(message),
    })
    assert.deepEqual(result, { commit: COMMIT, fileCount: 1, alreadyPublished: false })
    const clone = calls.find((args) => args[0] === "clone")
    const checkout = clone.at(-1)
    assert.equal(await readFile(path.join(checkout, "archives/session-1/evidence.txt"), "utf8"), "local")
    assert.ok(calls.some((args) => args[0] === "push"), "new archives must be pushed")
    assert.ok(calls.some((args) => args[0] === "hash-object"), "published blobs must be verified")
    assert.ok(progress.some((message) => message.includes("push finished")), "publication progress must be reported")
    await assert.rejects(readFile(path.dirname(checkout)), { code: "ENOENT" })
  })
})

test("accepts an existing archive only when inventory and blobs match", async () => {
  await withDirectory(async (root) => {
    const directory = path.join(root, "archive")
    await mkdir(directory)
    await writeFile(path.join(directory, "evidence.txt"), "local")
    const { runGit, calls } = createGitDouble({ archiveName: "session-2", existing: true })
    const result = await publishHarvesterArchive({
      directory,
      archiveName: "session-2",
      remote: REMOTE,
      commitMessage: "chore(archive): add Harvester session session-2",
      runGit,
      createTemporaryDirectory: (prefix) => mkdtemp(path.join(root, prefix)),
    })
    assert.deepEqual(result, { commit: COMMIT, fileCount: 1, alreadyPublished: true })
    assert.equal(calls.some((args) => args[0] === "push"), false)
    assert.equal(calls.some((args) => args[0] === "commit"), false)
  })
})

test("refuses an existing archive with a different inventory and never pushes", async () => {
  await withDirectory(async (root) => {
    const directory = path.join(root, "archive")
    await mkdir(directory)
    await writeFile(path.join(directory, "evidence.txt"), "local")
    const { runGit, calls } = createGitDouble({ archiveName: "session-3", existing: true, mismatch: true })
    await assert.rejects(
      publishHarvesterArchive({
        directory,
        archiveName: "session-3",
        remote: REMOTE,
        commitMessage: "chore(archive): add Harvester session session-3",
        runGit,
        createTemporaryDirectory: (prefix) => mkdtemp(path.join(root, prefix)),
      }),
      /different file inventory/,
    )
    assert.equal(calls.some((args) => args[0] === "push"), false)
  })
})

test("requires a commit message before starting any Git operation", async () => {
  let invoked = false
  await assert.rejects(
    publishHarvesterArchive({
      directory: "/unused",
      archiveName: "unused",
      remote: REMOTE,
      runGit: async () => { invoked = true },
    }),
    /non-empty commit message/,
  )
  assert.equal(invoked, false)
})
