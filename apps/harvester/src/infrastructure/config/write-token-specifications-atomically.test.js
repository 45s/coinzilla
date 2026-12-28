import test from "node:test"
import fs, { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import assert from "node:assert/strict"
import os from "node:os"
import path from "node:path"
import { writeTokenSpecificationsAtomically } from "./write-token-specifications-atomically.js"

function assertRegistryContainsExpectedMarkets({ registry }) {
  assert.deepEqual(
    registry.LINK.markets.LINKUSDT,
    {
      quoteAsset: "USDT",
      pricePrecision: 3,
      quantityPrecision: 2,
    },
    "Existing operator precision must win over a stale synchronization candidate.",
  )
  assert.deepEqual(
    registry.LINK.markets.LINKFDUSD,
    {
      quoteAsset: "FDUSD",
      pricePrecision: 2,
      quantityPrecision: 3,
    },
    "A missing market must be added atomically.",
  )
}

test("atomically adds market metadata without replacing existing operator specifications", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "token-specifications-"))
  t.after(() => rm(directory, {
    recursive: true,
    force: true,
  }))
  const specificationPath = path.join(directory, "token-specification.json")
  await writeFile(
    specificationPath,
    JSON.stringify({
      LINK: {
        baseAsset: "LINK",
        markets: {
          LINKUSDT: {
            quoteAsset: "USDT",
            pricePrecision: 3,
            quantityPrecision: 2,
          },
        },
      },
    }),
    "utf8",
  )

  await writeTokenSpecificationsAtomically({
    specificationPath,
    tokenSpecifications: {
      LINK: {
        baseAsset: "LINK",
        markets: {
          LINKUSDT: {
            quoteAsset: "USDT",
            pricePrecision: 8,
            quantityPrecision: 8,
          },
          LINKFDUSD: {
            quoteAsset: "FDUSD",
            pricePrecision: 2,
            quantityPrecision: 3,
          },
        },
      },
    },
  })

  const registry = JSON.parse(await readFile(specificationPath, "utf8"))
  assertRegistryContainsExpectedMarkets({ registry })
  assert.deepEqual(
    await readdir(directory),
    ["token-specification.json"],
    "The temporary replacement file must be removed after commit.",
  )
})

test("rejects malformed registry content before replacing the current file", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "token-specifications-invalid-"))
  t.after(() => rm(directory, {
    recursive: true,
    force: true,
  }))
  const specificationPath = path.join(directory, "token-specification.json")
  await writeFile(specificationPath, "{}", "utf8")

  await assert.rejects(
    writeTokenSpecificationsAtomically({
      specificationPath,
      tokenSpecifications: {
        LINK: {
          baseAsset: "OTHER",
          markets: {},
        },
      },
    }),
    /Token specification key and baseAsset must match/,
    "Invalid candidate metadata must be rejected before touching the registry.",
  )
  assert.equal(
    await readFile(specificationPath, "utf8"),
    "{}",
    "Invalid metadata must not modify the registry.",
  )
})

test("creates a missing market registry using default file permissions", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "token-specifications-new-"))
  t.after(() => rm(directory, {
    recursive: true,
    force: true,
  }))
  const specificationPath = path.join(directory, "token-specification.json")
  await writeTokenSpecificationsAtomically({
    specificationPath,
    tokenSpecifications: {
      LINK: {
        baseAsset: "LINK",
        markets: {
          LINKFDUSD: {
            quoteAsset: "FDUSD",
            pricePrecision: 2,
            quantityPrecision: 3,
          },
        },
      },
    },
  })
  const registry = JSON.parse(await readFile(specificationPath, "utf8"))
  assert.equal(registry.LINK.markets.LINKFDUSD.pricePrecision, 2)
})

test("rejects a missing specification path before filesystem access", async () => {
  await assert.rejects(
    writeTokenSpecificationsAtomically({
      specificationPath: " ",
      tokenSpecifications: {},
    }),
    /specificationPath must be a non-empty file path/,
  )
})

test("fails safely when the existing registry permissions cannot be inspected", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "token-specifications-stat-error-"))
  t.after(() => rm(directory, {
    recursive: true,
    force: true,
  }))
  const specificationPath = path.join(directory, "token-specification.json")
  await writeFile(specificationPath, JSON.stringify({}))
  t.mock.method(fs, "stat", async () => {
    throw Object.assign(new Error("permission denied"), { code: "EACCES" })
  })

  await assert.rejects(
    writeTokenSpecificationsAtomically({
      specificationPath,
      tokenSpecifications: {},
    }),
    /permission denied/,
  )
  assert.deepEqual(await readdir(directory), ["token-specification.json"])
})

test("preserves the registry and cleans up when the temporary write fails", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "token-specifications-write-error-"))
  t.after(() => rm(directory, {
    recursive: true,
    force: true,
  }))
  const specificationPath = path.join(directory, "token-specification.json")
  const original = JSON.stringify({})
  await writeFile(specificationPath, original)
  t.mock.method(fs, "writeFile", async () => {
    throw new Error("temporary write failed")
  })

  await assert.rejects(
    writeTokenSpecificationsAtomically({
      specificationPath,
      tokenSpecifications: {},
    }),
    /temporary write failed/,
  )
  assert.equal(await readFile(specificationPath, "utf8"), original)
  assert.deepEqual(await readdir(directory), ["token-specification.json"])
})

test("cleans up the temporary file when atomic replacement fails", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "token-specifications-rename-error-"))
  t.after(() => rm(directory, {
    recursive: true,
    force: true,
  }))
  const specificationPath = path.join(directory, "token-specification.json")
  const original = JSON.stringify({})
  await writeFile(specificationPath, original)
  t.mock.method(fs, "rename", async () => {
    throw new Error("atomic replacement failed")
  })

  await assert.rejects(
    writeTokenSpecificationsAtomically({
      specificationPath,
      tokenSpecifications: {},
    }),
    /atomic replacement failed/,
  )
  assert.equal(await readFile(specificationPath, "utf8"), original)
  assert.deepEqual(await readdir(directory), ["token-specification.json"])
})

test("preserves both replacement and cleanup errors when atomic replacement and cleanup fail", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "token-specifications-cleanup-error-"))
  t.after(() => rm(directory, {
    recursive: true,
    force: true,
  }))
  const specificationPath = path.join(directory, "token-specification.json")
  const original = JSON.stringify({})
  await writeFile(specificationPath, original)
  t.mock.method(fs, "rename", async () => {
    throw new Error("atomic replacement failed")
  })
  t.mock.method(fs, "unlink", async () => {
    throw new Error("temporary cleanup failed")
  })

  let operationError
  try {
    await writeTokenSpecificationsAtomically({
      specificationPath,
      tokenSpecifications: {},
    })
  } catch (error) {
    operationError = error
  }
  assert.ok(operationError instanceof AggregateError)
  assert.match(operationError.message, /replacement failed and temporary-file cleanup was incomplete/)
  assert.deepEqual(operationError.errors.map((item) => item.message), [
    "atomic replacement failed",
    "temporary cleanup failed",
  ])
  assert.equal(await readFile(specificationPath, "utf8"), original)
})

test("leaves malformed existing registry content untouched", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "token-specifications-malformed-"))
  t.after(() => rm(directory, {
    recursive: true,
    force: true,
  }))
  const specificationPath = path.join(directory, "token-specification.json")
  const malformed = "{not-json"
  await writeFile(specificationPath, malformed, "utf8")
  await assert.rejects(
    writeTokenSpecificationsAtomically({
      specificationPath,
      tokenSpecifications: {},
    }),
    /Unable to read current market specifications/,
  )
  assert.equal(await readFile(specificationPath, "utf8"), malformed)
  assert.deepEqual(await readdir(directory), ["token-specification.json"])
})
