import assert from "node:assert/strict"
import test from "node:test"

import { resolveMongoSrvSeedList } from "./srv-discovery.js"

function createDnsResolver({ srvRecords, txtRecords = [], srvError, txtError } = {}) {
  const calls = []
  return {
    calls,
    async resolveSrv(name) {
      calls.push({
        type: "SRV",
        name,
      })
      if (srvError) {
        throw srvError
      }
      return srvRecords
    },
    async resolveTxt(name) {
      calls.push({
        type: "TXT",
        name,
      })
      if (txtError) {
        throw txtError
      }
      return txtRecords
    },
  }
}

test("MongoDB SRV discovery resolves and validates every seed host", async () => {
  const dnsResolver = createDnsResolver({
    srvRecords: [
      {
        name: "node-1.example.com.",
        port: 27017,
        priority: 0,
        weight: 10,
      },
      {
        name: "node-2.example.com.",
        port: 27018,
        priority: 0,
        weight: 5,
      },
    ],
  })
  const result = await resolveMongoSrvSeedList({
    srvHost: "cluster0.example.com",
    dnsResolver,
  })
  assert.deepEqual(result.hosts, [
    {
      host: "node-1.example.com",
      port: 27017,
    },
    {
      host: "node-2.example.com",
      port: 27018,
    },
  ], "All normalized SRV targets must be retained as connection seeds")

  const customServiceResolver = createDnsResolver({
    srvRecords: [{
      name: "node.example.com",
      port: 27017,
    }],
  })
  await resolveMongoSrvSeedList({
    srvHost: "cluster0.example.com",
    srvServiceName: "custom-mongodb",
    dnsResolver: customServiceResolver,
  })
  assert.equal(
    customServiceResolver.calls.some((call) => call.name === "_custom-mongodb._tcp.cluster0.example.com"),
    true,
    "A configured SRV service name must be used in the DNS query",
  )
  assert.deepEqual(
    dnsResolver.calls.map(({ type, name }) => `${type}:${name}`).sort(),
    [
      "SRV:_mongodb._tcp.cluster0.example.com",
      "TXT:cluster0.example.com",
    ].sort(),
    "SRV and TXT lookups must use the official MongoDB DNS record names",
  )
})

test("MongoDB SRV discovery applies TXT defaults without overriding explicit URI options", async () => {
  const dnsResolver = createDnsResolver({
    srvRecords: [{
      name: "node.example.com",
      port: 27017,
    }],
    txtRecords: [["authSource=atlas-auth&replicaSet=atlas-rs"]],
  })
  const result = await resolveMongoSrvSeedList({
    srvHost: "cluster0.example.com",
    authSource: "uri-auth",
    userSpecifiedAuthSource: true,
    replicaSet: undefined,
    dnsResolver,
  })
  assert.equal(result.authSource, "uri-auth", "Explicit URI authSource must take precedence over DNS TXT")
  assert.equal(result.replicaSet, "atlas-rs", "DNS TXT replicaSet must be applied when the URI omits it")
})

test("MongoDB SRV discovery rejects empty, unsafe and out-of-domain DNS targets", async () => {
  const invalidRecords = [
    {
      name: "attacker.invalid",
      port: 27017,
    },
    {
      name: "node.example.com",
      port: 0,
    },
    {
      name: "127.0.0.1",
      port: 27017,
    },
    {
      name: ".",
      port: 27017,
    },
    {
      name: "-node.example.com",
      port: 27017,
    },
    {
      name: "node-.example.com",
      port: 27017,
    },
  ]
  for (const record of invalidRecords) {
    await assert.rejects(
      resolveMongoSrvSeedList({
        srvHost: "cluster0.example.com",
        dnsResolver: createDnsResolver({ srvRecords: [record] }),
      }),
      (error) => error instanceof TypeError,
      "Every SRV target must be a valid hostname within the URI's parent domain and have a valid port",
    )
  }
  await assert.rejects(
    resolveMongoSrvSeedList({
      srvHost: "cluster0.example.com",
      dnsResolver: createDnsResolver({ srvRecords: [] }),
    }),
    /no SRV records/i,
    "An empty SRV answer must fail rather than falling back to the URI hostname",
  )
})

test("MongoDB SRV discovery validates DNS TXT cardinality and allowed options", async () => {
  const srvRecords = [{
    name: "node.example.com",
    port: 27017,
  }]
  const invalidTxtRecords = [
    [["authSource=admin"], ["replicaSet=rs0"]],
    [["tls=false"]],
    [["authSource="]],
    [["loadBalanced=maybe"]],
  ]
  for (const txtRecords of invalidTxtRecords) {
    await assert.rejects(
      resolveMongoSrvSeedList({
        srvHost: "cluster0.example.com",
        dnsResolver: createDnsResolver({
          srvRecords,
          txtRecords,
        }),
      }),
      (error) => error instanceof TypeError,
      "Multiple TXT records, unsupported options and empty TXT values must be rejected",
    )
  }
})

test("MongoDB SRV discovery preserves DNS lookup failures and tolerates missing TXT records", async () => {
  const dnsFailure = Object.assign(new Error("DNS SRV lookup failed"), { code: "ESERVFAIL" })
  await assert.rejects(
    resolveMongoSrvSeedList({
      srvHost: "cluster0.example.com",
      dnsResolver: createDnsResolver({ srvError: dnsFailure }),
    }),
    (error) => error.cause === dnsFailure || error === dnsFailure,
    "The original SRV resolver failure must remain available to the provider error chain",
  )

  const missingTxt = Object.assign(new Error("No TXT records"), { code: "ENODATA" })
  const result = await resolveMongoSrvSeedList({
    srvHost: "cluster0.example.com",
    dnsResolver: createDnsResolver({
      srvRecords: [{
        name: "node.example.com",
        port: 27017,
      }],
      txtError: missingTxt,
    }),
  })
  assert.equal(result.authSource, undefined, "A missing optional TXT record must not prevent SRV discovery")
  const missingTxtByName = Object.assign(new Error("TXT name does not exist"), {
    code: "ENOTFOUND",
  })
  const noTxtResult = await resolveMongoSrvSeedList({
    srvHost: "cluster0.example.com",
    dnsResolver: createDnsResolver({
      srvRecords: [{
        name: "node.example.com",
        port: 27017,
      }],
      txtError: missingTxtByName,
    }),
  })
  assert.equal(noTxtResult.hosts.length, 1, "An ENOTFOUND TXT response must be treated as an absent optional TXT record")

})

test("MongoDB SRV discovery rejects invalid resolver contracts and malformed DNS names", async () => {
  await assert.rejects(
    resolveMongoSrvSeedList({
      srvHost: "cluster0.example.com",
      dnsResolver: {
        async resolveSrv() {
          return []
        },
      },
    }),
    /resolver must provide/i,
    "The injected DNS resolver must implement both SRV and TXT lookups",
  )
  await assert.rejects(
    resolveMongoSrvSeedList({
      srvHost: "not a valid hostname",
      dnsResolver: createDnsResolver({
        srvRecords: [],
      }),
    }),
    /valid DNS hostname/i,
    "The URI seed hostname must be validated before DNS lookup",
  )
  await assert.rejects(
    resolveMongoSrvSeedList({
      srvHost: "cluster0.example.com",
      dnsResolver: createDnsResolver({
        srvRecords: "not-an-array",
      }),
    }),
    /no SRV records/i,
    "A malformed SRV DNS response must be rejected",
  )
})

test("MongoDB SRV discovery deduplicates seeds and enforces parent-domain depth", async () => {
  const duplicateSeed = {
    name: "node.example.com",
    port: 27017,
  }
  const result = await resolveMongoSrvSeedList({
    srvHost: "cluster0.example.com",
    dnsResolver: createDnsResolver({
      srvRecords: [
        duplicateSeed,
        duplicateSeed,
      ],
    }),
  })
  assert.equal(result.hosts.length, 1, "Duplicate DNS SRV targets must not create duplicate connection attempts")

  await assert.rejects(
    resolveMongoSrvSeedList({
      srvHost: "example.com",
      dnsResolver: createDnsResolver({
        srvRecords: [{
          name: "example.com",
          port: 27017,
        }],
      }),
    }),
    /additional domain level/i,
    "A two-label SRV URI hostname requires a returned target with an additional domain level",
  )
})

test("MongoDB SRV discovery retries DNS timeouts and respects explicit replicaSet options", async () => {
  let srvCalls = 0
  let txtCalls = 0
  const dnsTimeout = Object.assign(new Error("DNS timed out"), {
    code: "ETIMEOUT",
  })
  const result = await resolveMongoSrvSeedList({
    srvHost: "cluster0.example.com",
    authSource: "admin",
    userSpecifiedAuthSource: false,
    replicaSet: "uri-rs",
    userSpecifiedReplicaSet: true,
    dnsResolver: {
      async resolveSrv() {
        srvCalls += 1
        if (srvCalls === 1) {
          throw dnsTimeout
        }
        return [{
          name: "node.example.com",
          port: 27017,
        }]
      },
      async resolveTxt() {
        txtCalls += 1
        if (txtCalls === 1) {
          throw dnsTimeout
        }
        return [["authSource=txt-auth&replicaSet=txt-rs"]]
      },
    },
  })
  assert.equal(srvCalls, 2, "A DNS SRV timeout must be retried once")
  assert.equal(txtCalls, 2, "A DNS TXT timeout must be retried once")
  assert.equal(result.authSource, "txt-auth", "TXT authSource must apply when the URI does not specify it")
  assert.equal(result.replicaSet, "uri-rs", "An explicit URI replicaSet must override TXT defaults")
})

test("MongoDB SRV discovery validates TXT record shape and load-balanced options", async () => {
  const srvRecords = [{
    name: "node.example.com",
    port: 27017,
  }]
  for (const txtRecords of [[null], [["authSource", 7]], [["replicaSet=rs0&replicaSet=rs1"]]]) {
    await assert.rejects(
      resolveMongoSrvSeedList({
        srvHost: "cluster0.example.com",
        dnsResolver: createDnsResolver({
          srvRecords,
          txtRecords,
        }),
      }),
      (error) => error instanceof TypeError,
      "Malformed TXT records and repeated options must be rejected",
    )
  }

  const disabledLoadBalanced = await resolveMongoSrvSeedList({
    srvHost: "cluster0.example.com",
    dnsResolver: createDnsResolver({
      srvRecords,
      txtRecords: [["loadBalanced=false"]],
    }),
  })
  assert.equal(disabledLoadBalanced.hosts.length, 1, "TXT loadBalanced=false must remain compatible with the non-load-balanced provider")

  await assert.rejects(
    resolveMongoSrvSeedList({
      srvHost: "cluster0.example.com",
      dnsResolver: createDnsResolver({
        srvRecords,
        txtRecords: [["loadBalanced=true"]],
      }),
    }),
    /load-balanced topology is not supported/i,
    "TXT loadBalanced=true must not enable an unsupported topology",
  )
})
