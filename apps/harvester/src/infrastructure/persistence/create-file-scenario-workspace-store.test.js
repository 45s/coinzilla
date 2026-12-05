import assert from "node:assert/strict"
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { createFileScenarioWorkspaceStore } from "./create-file-scenario-workspace-store.js"

async function createDirectory() {
  return mkdtemp(path.join(os.tmpdir(), "coinzilla-dsr-workspace-"))
}

test("initializes a private workspace and returns empty profile and session collections", async (t) => {
  const root = await createDirectory()
  t.after(() => rm(root, {
    recursive: true,
    force: true,
  }))
  const store = createFileScenarioWorkspaceStore({
    directory: path.join(root, "workspace"),
  })
  assert.deepEqual(await store.read(), {
    version: 1,
    graphs: [],
    profiles: [],
    sessions: [],
  })
  const serialized = await readFile(path.join(root, "workspace", "workspace.json"), "utf8")
  assert.deepEqual(JSON.parse(serialized), {
    version: 1,
    graphs: [],
    profiles: [],
    sessions: [],
  }, "A new workspace must persist all three independently managed collections.")
})

test("persists profiles and graph sessions across store instances", async (t) => {
  const root = await createDirectory()
  t.after(() => rm(root, {
    recursive: true,
    force: true,
  }))
  const directory = path.join(root, "workspace")
  const first = createFileScenarioWorkspaceStore({ directory })
  await first.write({
    graphs: [{
      graphId: "graph-1",
      name: "Concurrent orders",
    }],
    profiles: [{
      profileId: "profile-1",
      name: "Market tick",
    }],
    sessions: [{
      sessionId: "session-1",
      status: "PAUSED",
    }],
  })
  const second = createFileScenarioWorkspaceStore({ directory })
  assert.deepEqual(await second.read(), {
    version: 1,
    graphs: [{
      graphId: "graph-1",
      name: "Concurrent orders",
    }],
    profiles: [{
      profileId: "profile-1",
      name: "Market tick",
    }],
    sessions: [{
      sessionId: "session-1",
      status: "PAUSED",
    }],
  })
})

test("migrates an existing version-one workspace without a graphs collection", async (t) => {
  const root = await createDirectory()
  t.after(() => rm(root, {
    recursive: true,
    force: true,
  }))
  const directory = path.join(root, "workspace")
  await mkdir(directory, { recursive: true })
  await writeFile(path.join(directory, "workspace.json"), JSON.stringify({
    version: 1,
    profiles: [],
    sessions: [],
  }), { mode: 0o600 })
  const store = createFileScenarioWorkspaceStore({ directory })
  assert.deepEqual(await store.read(), {
    version: 1,
    graphs: [],
    profiles: [],
    sessions: [],
  })
})

test("fails closed on malformed workspace JSON without replacing the original file", async (t) => {
  const root = await createDirectory()
  t.after(() => rm(root, {
    recursive: true,
    force: true,
  }))
  const directory = path.join(root, "workspace")
  await mkdir(directory, { recursive: true })
  const filename = path.join(directory, "workspace.json")
  await writeFile(filename, "{broken", { mode: 0o600 })
  const store = createFileScenarioWorkspaceStore({ directory })
  await assert.rejects(store.read(), /invalid JSON/)
  assert.equal(await readFile(filename, "utf8"), "{broken")
})

test("refuses to overwrite corrupted workspace data during writes", async (t) => {
  const root = await createDirectory()
  t.after(() => rm(root, {
    recursive: true,
    force: true,
  }))
  const directory = path.join(root, "workspace")
  await mkdir(directory, { recursive: true })
  const filename = path.join(directory, "workspace.json")
  await writeFile(filename, "{broken", { mode: 0o600 })
  const store = createFileScenarioWorkspaceStore({ directory })
  await assert.rejects(store.write({ profiles: [],
     sessions: [] }), /invalid JSON/)
  assert.equal(await readFile(filename, "utf8"), "{broken")
})

test("rejects a symbolic-link workspace file", async (t) => {
  const root = await createDirectory()
  t.after(() => rm(root, {
    recursive: true,
    force: true,
  }))
  const directory = path.join(root, "workspace")
  const outside = path.join(root, "outside.json")
  await mkdir(directory, { recursive: true })
  await writeFile(
    outside,
    JSON.stringify({
      version: 1,
      profiles: [],
      sessions: [],
    }),
  )
  try {
    await symlink(outside, path.join(directory, "workspace.json"))
  } catch (error) {
    if (process.platform === "win32" && ["EPERM", "EACCES", "ENOTSUP"].includes(error.code)) {
      t.skip("The Windows runner does not grant symbolic-link creation privileges.")
      return
    }
    throw error
  }
  const store = createFileScenarioWorkspaceStore({ directory })
  await assert.rejects(store.read(), /symbolic link/)
})

test("rejects a symbolic-link ancestor before creating the workspace directory", async (t) => {
  const root = await createDirectory()
  t.after(() => rm(root, {
    recursive: true,
    force: true,
  }))
  const outside = path.join(root, "outside")
  const linkedDirectory = path.join(root, "linked")
  await mkdir(outside, { recursive: true })
  try {
    await symlink(outside, linkedDirectory, process.platform === "win32" ? "junction" : "dir")
  } catch (error) {
    if (process.platform === "win32" && ["EPERM", "EACCES", "ENOTSUP"].includes(error.code)) {
      t.skip("The Windows runner does not grant symbolic-link creation privileges.")
      return
    }
    throw error
  }
  const store = createFileScenarioWorkspaceStore({
    directory: path.join(linkedDirectory, "nested-workspace"),
  })

  await assert.rejects(store.read(), /symbolic link/)
  await assert.rejects(
    lstat(path.join(outside, "nested-workspace")),
    {
      code: "ENOENT",
    },
  )
})

test("rejects unsafe workspace directory configuration", () => {
  assert.throws(() => createFileScenarioWorkspaceStore({ directory: "relative/path" }), /absolute path/)
  assert.throws(() => createFileScenarioWorkspaceStore({ directory: path.parse(os.tmpdir()).root }), /filesystem root/)
})
