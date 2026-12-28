import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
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
