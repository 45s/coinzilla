import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile, readdir, rm, unlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { writeTokenSpecificationsAtomically } from "./write-token-specifications-atomically.js"

async function releaseInitialLock({ lockPath }) {
  try {
    if (await readFile(lockPath, "utf8") === "active") {
      await unlink(lockPath)
    }
  } catch {
    // The writer may have already acquired or released the lock.
  }
}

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
    "Temporary and lock files must be removed after commit.",
  )
})

test("refuses to write while another market specification synchronization holds the lock", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "token-specifications-lock-"))
  t.after(() => rm(directory, {
    recursive: true,
    force: true,
  }))
  const specificationPath = path.join(directory, "token-specification.json")
  await writeFile(specificationPath, "{}", "utf8")
  await writeFile(
    path.join(directory, "token-specification.json.market-specifications.lock"),
    "active",
    "utf8",
  )

  await assert.rejects(
    writeTokenSpecificationsAtomically({
      specificationPath,
      tokenSpecifications: {},
      lockRetryAttempts: 0,
    }),
    /Market specification synchronization lock is still held/,
    "A concurrent writer must not replace or race the active registry write.",
  )
  assert.equal(
    await readFile(specificationPath, "utf8"),
    "{}",
    "A lock conflict must leave the registry untouched.",
  )
})

test("waits for an active writer and then merges the new market", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "token-specifications-wait-"))
  t.after(() => rm(directory, {
    recursive: true,
    force: true,
  }))
  const specificationPath = path.join(directory, "token-specification.json")
  const lockPath = path.join(directory, "token-specification.json.market-specifications.lock")
  await writeFile(specificationPath, "{}", "utf8")
  await writeFile(lockPath, "active", "utf8")
  setTimeout(() => releaseInitialLock({ lockPath }), 20)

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
    lockRetryAttempts: 10,
    lockRetryDelayMs: 10,
  })

  const registry = JSON.parse(await readFile(specificationPath, "utf8"))
  assert.equal(
    registry.LINK.markets.LINKFDUSD.pricePrecision,
    2,
    "A waiting writer must complete after the active lock is released.",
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
    "Invalid candidate metadata must be rejected before acquiring the write lock.",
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

test("rejects invalid lock retry settings before acquiring the lock", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "token-specifications-retry-"))
  t.after(() => rm(directory, {
    recursive: true,
    force: true,
  }))
  const specificationPath = path.join(directory, "token-specification.json")
  await assert.rejects(
    writeTokenSpecificationsAtomically({
      specificationPath,
      tokenSpecifications: {},
      lockRetryAttempts: -1,
    }),
    /Market specification lock retry settings must be non-negative integers/,
  )
  assert.deepEqual(await readdir(directory), [])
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
