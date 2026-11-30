import assert from "node:assert/strict"
import test from "node:test"

import {
  parseMongoConnectionString,
  performMongoHandshake,
} from "./handshake.js"

test("MongoDB URI parser rejects malformed schemes, fragments, duplicate options, and invalid option values", () => {
  const invalidUris = [
    { value: null,
expected: /non-empty string/ },
    { value: "",
expected: /non-empty string/ },
    { value: "http://localhost/app",
expected: /mongodb:\/\// },
    { value: "mongodb://",
expected: /invalid|host/i },
    { value: "mongodb://localhost/app#fragment",
expected: /fragments/ },
    { value: "mongodb://localhost/app?tls=maybe",
expected: /tls must be true or false/ },
    { value: "mongodb://localhost/app?loadBalanced=maybe",
expected: /loadBalanced must be true or false/ },
    { value: "mongodb://localhost/app?connectTimeoutMS=0",
expected: /positive safe integer/ },
    { value: "mongodb://localhost/app?socketTimeoutMS=abc",
expected: /positive safe integer/ },
    { value: "mongodb://localhost/app?authSource=admin&authSource=other",
expected: /must not be repeated/ },
    { value: "mongodb://localhost/bad%24name",
expected: /unsupported character/ },
  ]
  for (const invalidUri of invalidUris) {
    assert.throws(
      () => parseMongoConnectionString(invalidUri.value),
      invalidUri.expected,
    )
  }
})

test("MongoDB handshake validates transport, database, server response, and configured credentials", async () => {
  await assert.rejects(
    performMongoHandshake({ transport: null }),
    /requires a connected command transport/,
  )
  await assert.rejects(
    performMongoHandshake({
      transport: { async command() { return { ok: 1 } } },
      databaseName: "",
    }),
    /database name must be a non-empty string/,
  )
  await assert.rejects(
    performMongoHandshake({
      transport: { async command() { return { ok: 0,
errmsg: "hello failed" } } },
    }),
    /hello failed/,
  )
  await assert.rejects(
    performMongoHandshake({
      transport: {
        async command() {
          return {
            ok: 1,
            minWireVersion: 13,
            maxWireVersion: 25,
            isWritablePrimary: true,
          }
        },
      },
      username: "alice",
    }),
    /password must be a string/,
  )
})

test("MongoDB URI parser rejects incomplete credentials and accepts explicit false TLS", () => {
  assert.throws(
    () => parseMongoConnectionString("mongodb://:secret@localhost/app"),
    /password requires a username/,
  )
  assert.throws(
    () => parseMongoConnectionString("mongodb://alice@localhost/app"),
    /username requires a password/,
  )
  assert.equal(
    parseMongoConnectionString("mongodb://localhost/app?tls=false").tls,
    false,
  )
})

test("MongoDB handshake rejects unsupported requested and server mechanisms", async () => {
  const baseHello = {
    ok: 1,
    minWireVersion: 13,
    maxWireVersion: 25,
    isWritablePrimary: true,
  }
  const unsupportedRequested = {
    async command() {
      return baseHello
    },
  }
  await assert.rejects(
    performMongoHandshake({
      transport: unsupportedRequested,
      username: "alice",
      password: "secret",
      authMechanism: "PLAIN",
    }),
    /Unsupported MongoDB authentication mechanism/,
  )

  const unsupportedByServer = {
    async command() {
      return {
        ...baseHello,
        saslSupportedMechs: ["SCRAM-SHA-1"],
      }
    },
  }
  await assert.rejects(
    performMongoHandshake({
      transport: unsupportedByServer,
      username: "alice",
      password: "secret",
      authMechanism: "SCRAM-SHA-256",
    }),
    /does not support SCRAM-SHA-256/,
  )
})

test("MongoDB handshake selects a server-supported SCRAM mechanism", async () => {
  const baseHello = {
    ok: 1,
    minWireVersion: 13,
    maxWireVersion: 25,
    isWritablePrimary: true,
  }
  for (const supported of [["SCRAM-SHA-1"], []]) {
    const commands = []
    const transport = {
      async command({ body }) {
        commands.push(body)
        if (body.hello) {
          return {
            ...baseHello,
            saslSupportedMechs: supported,
          }
        }
        return {
          ok: 0,
          errmsg: "authentication failed",
        }
      },
    }
    await assert.rejects(
      performMongoHandshake({
        transport,
        username: "alice",
        password: "secret",
      }),
      /authentication failed/,
    )
    assert.equal(
      commands[1].mechanism,
      supported.length === 0 ? "SCRAM-SHA-256" : "SCRAM-SHA-1",
    )
  }
})


test("MongoDB URI parser reads credentials, database, authentication source, and timeouts", () => {
  assert.deepEqual(
    parseMongoConnectionString("mongodb://alice:p%40ss@db.example:27018/app?authSource=admin&tls=true&connectTimeoutMS=4000"),
    {
      host: "db.example",
      port: 27018,
      username: "alice",
      password: "p@ss",
      databaseName: "app",
      authSource: "admin",
      userSpecifiedAuthSource: true,
      authMechanism: undefined,
      tls: true,
      replicaSet: undefined,
      userSpecifiedReplicaSet: false,
      directConnection: false,
      connectTimeoutMS: 4000,
      socketTimeoutMS: 30000,
      srv: false,
      srvHost: undefined,
      srvServiceName: "mongodb",
      retryWrites: true,
      appName: undefined,
      writeConcern: undefined,
    },
  )
})

test("MongoDB standard URI parser rejects multi-host seed lists", () => {
  assert.throws(
    () => parseMongoConnectionString("mongodb://one:27017,two:27017/app"),
    /single seed host/i,
  )
})


test("MongoDB URI parser supports IPv6 seeds and rejects unknown or unsafe options", () => {
  assert.equal(
    parseMongoConnectionString("mongodb://[::1]:27017/app?directConnection=true").host,
    "::1",
  )
  assert.equal(
    parseMongoConnectionString("mongodb://localhost/app?directConnection=true").directConnection,
    true,
  )
  assert.throws(
    () => parseMongoConnectionString("mongodb://localhost/app?serverSelectionTimeoutMS=5000"),
    /option serverSelectionTimeoutMS is not supported/i,
  )
  assert.equal(
    parseMongoConnectionString("mongodb://localhost/app?retryWrites=true").retryWrites,
    true,
    "The standard MongoDB URI retryWrites=true option must be accepted",
  )
  assert.equal(
    parseMongoConnectionString("mongodb://localhost/app?retryWrites=false").retryWrites,
    false,
    "The URI must allow retryable writes to be explicitly disabled",
  )
  assert.throws(
    () => parseMongoConnectionString("mongodb://localhost/app?retryWrites=maybe"),
    /retryWrites must be true or false/i,
    "Malformed retryWrites values must be rejected before connecting",
  )
})


test("MongoDB URI parser validates credential pairs, host lists, and unsupported topology options", () => {
  const credentials = parseMongoConnectionString(
    "mongodb://alice:p%40ss@db.example:27018/app?authSource=admin&tls=true",
  )
  assert.equal(credentials.username, "alice")
  assert.equal(credentials.password, "p@ss")
  assert.equal(credentials.authSource, "admin")
  assert.equal(credentials.port, 27018)
  assert.throws(
    () => parseMongoConnectionString("mongodb://alice@localhost/app"),
    /username requires a password/,
  )
  assert.throws(
    () => parseMongoConnectionString("mongodb://localhost,other/app"),
    /single seed host/,
  )
  assert.throws(
    () => parseMongoConnectionString("mongodb://localhost/app?tls=true&ssl=false"),
    /cannot specify both tls and ssl/,
  )
  assert.throws(
    () => parseMongoConnectionString("mongodb://localhost/app?loadBalanced=true"),
    /load-balanced topology/,
  )
  assert.throws(
    () => parseMongoConnectionString("mongodb://localhost/app?compressors=zlib"),
    /wire compression/,
  )
  assert.throws(
    () => parseMongoConnectionString("mongodb://localhost/app?readPreference=secondary"),
    /primary read preference/,
  )
  assert.throws(
    () => parseMongoConnectionString("mongodb://localhost/app?directConnection=maybe"),
    /directConnection must be true or false/,
  )
})


test("MongoDB handshake advertises credentials and negotiates the server-supported SCRAM mechanism", async () => {
  const calls = []
  const transport = {
    async command({ body }) {
      calls.push(body)
      if (body.hello === 1) {
        return {
          ok: 1,
          minWireVersion: 13,
          maxWireVersion: 25,
          isWritablePrimary: true,
          saslSupportedMechs: ["SCRAM-SHA-1"],
        }
      }
      return {
        ok: 0,
        errmsg: "intentional authentication stop",
        code: 18,
      }
    },
  }

  await assert.rejects(
    performMongoHandshake({
      transport,
      databaseName: "app",
      username: "alice",
      password: "secret",
      authSource: "admin",
    }),
    /intentional authentication stop/,
  )
  assert.equal(calls[0].saslSupportedMechs, "admin.alice")
  assert.equal(calls[1].mechanism, "SCRAM-SHA-1")
  assert.equal(calls[1].$db, "admin")
})

test("MongoDB handshake rejects a requested mechanism not advertised by the server", async () => {
  const transport = {
    async command({ body }) {
      if (body.hello === 1) {
        return {
          ok: 1,
          minWireVersion: 13,
          maxWireVersion: 25,
          isWritablePrimary: true,
          saslSupportedMechs: ["SCRAM-SHA-1"],
        }
      }
      throw new Error("Authentication must not start")
    },
  }

  await assert.rejects(
    performMongoHandshake({
      transport,
      username: "alice",
      password: "secret",
      authMechanism: "SCRAM-SHA-256",
    }),
    /does not support SCRAM-SHA-256/,
  )
})

test("MongoDB handshake rejects replica-set mismatches and secondaries without a primary address", async () => {
  await assert.rejects(
    performMongoHandshake({
      transport: {
        async command() {
          return {
            ok: 1,
            minWireVersion: 13,
            maxWireVersion: 25,
            isWritablePrimary: true,
            setName: "actual",
          }
        },
      },
      replicaSet: "expected",
    }),
    /does not match requested replica set/,
  )

  await assert.rejects(
    performMongoHandshake({
      transport: {
        async command() {
          return {
            ok: 1,
            minWireVersion: 13,
            maxWireVersion: 25,
            isWritablePrimary: false,
            setName: "replica",
          }
        },
      },
    }),
    /did not advertise a writable primary/,
  )
})

test("MongoDB handshake exposes only standalone and replica-set support", async () => {
  for (const [hello, topology, transactionSupported] of [
    [{ isWritablePrimary: true,
minWireVersion: 13,
maxWireVersion: 17 }, "standalone", false],
    [{ isWritablePrimary: true,
setName: "rs0",
minWireVersion: 13,
maxWireVersion: 21,
logicalSessionTimeoutMinutes: 30 }, "replicaSet", true],
  ]) {
    const commands = []
    const result = await performMongoHandshake({
      transport: {
        async command(input) {
          commands.push(input.body)
          return { ok: 1,
...hello }
        },
      },
      databaseName: "app",
    })

    assert.equal(result.topology, topology)
    assert.equal(result.transactionSupported, transactionSupported)
    assert.equal(commands[0].hello, 1)
    assert.equal(commands[0].$db, "admin")
  }
})


test("MongoDB handshake rejects servers outside the documented wire-version range", async () => {
  for (const hello of [
    { minWireVersion: 0,
maxWireVersion: 12,
isWritablePrimary: true },
    { minWireVersion: 26,
maxWireVersion: 30,
isWritablePrimary: true },
  ]) {
    await assert.rejects(
      performMongoHandshake({
        transport: {
          async command() {
            return { ok: 1,
...hello }
          },
        },
      }),
      /wire protocol version range/i,
    )
  }
})


test("MongoDB handshake accepts compatible wire-version overlap even when the server maximum is newer", async () => {
  const result = await performMongoHandshake({
    transport: {
      async command() {
        return {
          ok: 1,
          minWireVersion: 25,
          maxWireVersion: 26,
          isWritablePrimary: true,
        }
      },
    },
  })

  assert.equal(result.maxWireVersion, 26)
})

test("MongoDB handshake rejects unsupported wire versions and a missing writable primary", async () => {
  await assert.rejects(
    performMongoHandshake({
      transport: {
        async command() {
          return { ok: 1,
minWireVersion: 30,
maxWireVersion: 31,
isWritablePrimary: true }
        },
      },
    }),
    /wire protocol version/i,
  )

  await assert.rejects(
    performMongoHandshake({
      transport: {
        async command() {
          return {
            ok: 1,
            minWireVersion: 13,
            maxWireVersion: 17,
            setName: "rs0",
            isWritablePrimary: false,
          }
        },
      },
    }),
    /primary/i,
  )
})


test("MongoDB URI parser rejects unsupported options instead of silently ignoring them", () => {
  assert.throws(
    () => parseMongoConnectionString("mongodb://localhost/app?readPreference=secondary"),
    /primary read preference only/i,
  )
  assert.throws(
    () => parseMongoConnectionString("mongodb://localhost/app?tls=true&tls=false"),
    /must not be repeated/i,
  )
})

test("MongoDB URI parser normalizes IPv6 hosts and rejects credentials without a username", () => {
  assert.equal(
    parseMongoConnectionString("mongodb://[::1]:27018/app").host,
    "::1",
  )
  assert.throws(
    () => parseMongoConnectionString("mongodb://:password@localhost/app"),
    /username/i,
  )
})


test("MongoDB URI parser rejects a password without a username", () => {
  assert.throws(
    () => parseMongoConnectionString("mongodb://:password@localhost/app"),
    /password requires a username/i,
  )
})


test("MongoDB handshake rejects server wire versions newer than the implemented protocol ceiling", async () => {
  await assert.rejects(
    performMongoHandshake({
      transport: {
        async command() {
          return {
            ok: 1,
            minWireVersion: 26,
            maxWireVersion: 27,
            isWritablePrimary: true,
          }
        },
      },
      databaseName: "app",
    }),
    /wire protocol version range 26-27 is not supported/i,
  )
})


test("MongoDB handshake rejects load-balanced servers even without a URI flag", async () => {
  await assert.rejects(
    performMongoHandshake({
      transport: {
        async command() {
          return {
            ok: 1,
            minWireVersion: 13,
            maxWireVersion: 25,
            isWritablePrimary: true,
            serviceId: "load-balanced-service",
          }
        },
      },
      databaseName: "app",
    }),
    /load-balanced topology is not supported/i,
  )
})


test("MongoDB URI parser rejects conflicting TLS aliases and empty read preference", () => {
  assert.throws(
    () => parseMongoConnectionString("mongodb://localhost/app?tls=true&ssl=false"),
    /cannot specify both tls and ssl/i,
  )
  assert.throws(
    () => parseMongoConnectionString("mongodb://localhost/app?readPreference="),
    /primary read preference only/i,
  )
})

test("MongoDB handshake rejects sharded/mongos topology outside the supported contract", async () => {
  await assert.rejects(
    performMongoHandshake({
      transport: {
        async command() {
          return {
            ok: 1,
            minWireVersion: 13,
            maxWireVersion: 25,
            isWritablePrimary: true,
            msg: "isdbgrid",
            logicalSessionTimeoutMinutes: 30,
          }
        },
      },
      databaseName: "app",
    }),
    /sharded topology is not supported/i,
  )
})

test("MongoDB SRV URI parser accepts a single DNS seed and defaults TLS to enabled", () => {
  const parsed = parseMongoConnectionString(
    "mongodb+srv://alice:p%40ss@cluster0.example.com/ledger?authSource=admin&replicaSet=atlas-rs",
  )
  assert.equal(parsed.srv, true, "SRV URIs must be identified for asynchronous DNS seed discovery")
  assert.equal(parsed.srvHost, "cluster0.example.com", "The SRV hostname must be retained for DNS queries")
  assert.equal(parsed.host, "cluster0.example.com", "The SRV hostname must remain the initial seed identity")
  assert.equal(parsed.username, "alice", "Credentials must be decoded from the SRV URI")
  assert.equal(parsed.password, "p@ss", "Percent-encoded credentials must be decoded")
  assert.equal(parsed.databaseName, "ledger", "The URI path must retain the target database")
  assert.equal(parsed.authSource, "admin", "An explicit authSource must override the URI path database")
  assert.equal(parsed.replicaSet, "atlas-rs", "An explicit replicaSet must be retained")
  assert.equal(parsed.tls, true, "SRV URIs must enable TLS by default")
})

test("MongoDB SRV URI parser allows explicit TLS disablement and rejects invalid authorities", () => {
  const parsed = parseMongoConnectionString(
    "mongodb+srv://cluster0.example.com/ledger?tls=false",
  )
  assert.equal(parsed.tls, false, "An explicit tls=false query option must override the SRV TLS default")

  const invalidUris = [
    {
      value: "mongodb+srv://cluster0.example.com:27017/ledger",
      expected: /port.*not allowed|must not specify.*port/i,
    },
    {
      value: "mongodb+srv://one.example.com,two.example.com/ledger",
      expected: /single.*host|one host/i,
    },
    {
      value: "mongodb+srv://127.0.0.1/ledger",
      expected: /hostname|DNS name|IP address/i,
    },
    {
      value: "mongodb+srv://cluster0.example.com/ledger?directConnection=true",
      expected: /directConnection.*SRV|SRV.*directConnection/i,
    },
  ]
  for (const invalidUri of invalidUris) {
    assert.throws(
      () => parseMongoConnectionString(invalidUri.value),
      invalidUri.expected,
      "Invalid SRV connection-string authorities and incompatible options must fail before DNS resolution",
    )
  }
})

test("MongoDB SRV URI option names are case-insensitive and duplicate names are rejected", () => {
  const parsed = parseMongoConnectionString(
    "mongodb+srv://cluster0.example.com/ledger?AUTHSOURCE=admin&TLS=false&REPLICASET=atlas-rs&SRVSERVICENAME=custom",
  )
  assert.equal(parsed.authSource, "admin", "URI authSource option names must be case-insensitive")
  assert.equal(parsed.tls, false, "URI TLS option names must be case-insensitive")
  assert.equal(parsed.replicaSet, "atlas-rs", "URI replicaSet option names must be case-insensitive")
  assert.equal(parsed.srvServiceName, "custom", "URI srvServiceName option names must be case-insensitive")
  assert.throws(
    () => parseMongoConnectionString(
      "mongodb+srv://cluster0.example.com/ledger?authSource=admin&AUTHSOURCE=other",
    ),
    /must not be repeated/i,
    "Options repeated with different casing must be rejected as duplicates",
  )
})


test("MongoDB URI parser supports the Atlas retryable-write and write-concern options", () => {
  const parsed = parseMongoConnectionString(
    "mongodb+srv://alice:secret@cluster0.example.com/ledger?retryWrites=true&w=majority&journal=true&wtimeoutMS=5000",
  )

  assert.equal(parsed.retryWrites, true,
    "Atlas retryWrites=true must be represented as an enabled provider capability")
  assert.deepEqual(parsed.writeConcern, {
    w: "majority",
    journal: true,
    wtimeoutMS: 5000,
  }, "Atlas write-concern URI options must be parsed into the provider-neutral option shape")
  assert.equal(
    parseMongoConnectionString("mongodb://localhost/app").retryWrites,
    true,
    "retryWrites must default to true as required by the MongoDB retryable writes specification",
  )
  assert.deepEqual(
    parseMongoConnectionString("mongodb://localhost/app?w=2&journal=false&wtimeoutMS=0").writeConcern,
    {
      w: 2,
      journal: false,
      wtimeoutMS: 0,
    },
    "Numeric write concern and zero timeout values must be preserved",
  )
  assert.deepEqual(
    parseMongoConnectionString("mongodb://localhost/app?w=dc-east").writeConcern,
    { w: "dc-east" },
    "Custom write concern tag modes must remain strings",
  )
})

test("MongoDB URI parser validates write-concern URI option values", () => {
  const invalidUris = [
    {
      value: "mongodb://localhost/app?w=-1",
      expected: /w.*non-negative/i,
    },
    {
      value: "mongodb://localhost/app?w=0",
      expected: /unacknowledged.*not supported/i,
    },
    {
      value: "mongodb://localhost/app?w=1.5",
      expected: /w.*integer/i,
    },
    {
      value: "mongodb://localhost/app?journal=maybe",
      expected: /journal.*true or false/i,
    },
    {
      value: "mongodb://localhost/app?wtimeoutMS=-1",
      expected: /wtimeoutMS.*non-negative/i,
    },
    {
      value: "mongodb://localhost/app?wtimeoutMS=1.5",
      expected: /wtimeoutMS.*integer/i,
    },
  ]

  for (const invalidUri of invalidUris) {
    assert.throws(
      () => parseMongoConnectionString(invalidUri.value),
      invalidUri.expected,
      `Invalid MongoDB URI option must be rejected: ${invalidUri.value.split("?")[1]}`,
    )
  }
})

test("MongoDB Atlas appName URI option is parsed and sent in client handshake metadata", async () => {
  const parsed = parseMongoConnectionString(
    "mongodb+srv://cluster0.example.com/ledger?retryWrites=true&w=majority&appName=Cluster0",
  )
  assert.equal(parsed.appName, "Cluster0")

  const commands = []
  await performMongoHandshake({
    transport: {
      async command({ body }) {
        commands.push(body)
        return {
          ok: 1,
          minWireVersion: 13,
          maxWireVersion: 25,
          isWritablePrimary: true,
        }
      },
    },
    appName: parsed.appName,
  })

  assert.deepEqual(commands[0].client.application, { name: "Cluster0" })
})

test("MongoDB appName truncates at 128 UTF-8 bytes without splitting characters", () => {
  assert.equal(
    parseMongoConnectionString("mongodb://localhost/app?appName=").appName,
    "",
  )
  assert.equal(
    parseMongoConnectionString(`mongodb://localhost/app?APPNAME=${"a".repeat(128)}`).appName,
    "a".repeat(128),
  )
  assert.equal(
    parseMongoConnectionString(`mongodb://localhost/app?appName=${"a".repeat(129)}`).appName,
    "a".repeat(128),
  )
  assert.equal(
    parseMongoConnectionString(`mongodb://localhost/app?appName=${"é".repeat(65)}`).appName,
    "é".repeat(64),
  )
})

test("MongoDB handshake omits empty application names", async () => {
  let hello
  await performMongoHandshake({
    transport: {
      async command({ body }) {
        hello = body
        return {
          ok: 1,
          minWireVersion: 13,
          maxWireVersion: 25,
          isWritablePrimary: true,
        }
      },
    },
    appName: "",
  })
  assert.equal(Object.hasOwn(hello.client, "application"), false)
})
