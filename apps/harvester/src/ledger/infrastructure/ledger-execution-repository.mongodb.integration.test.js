import { createDatabase, createMongoProvider } from "@coinzilla/db"
import { it } from "node:test"
import { createLedgerExecutionRepository } from "./ledger-execution-repository.js"
import { verifyLedgerExecutionRepositoryContract } from "../../../test/support/ledger-execution-repository-contract.js"

const mongoUri = process.env.HARVESTER_LEDGER_MONGODB_TEST_URI
  ?? process.env.MONGODB_URI
const databaseName = process.env.HARVESTER_LEDGER_MONGODB_TEST_DATABASE
  ?? "coinzilla_ledger_contract_tests"

it("satisfies the Ledger execution repository contract with the real MongoDB provider", {
  skip: mongoUri ? false : "Set HARVESTER_LEDGER_MONGODB_TEST_URI or MONGODB_URI to run the real MongoDB Ledger contract.",
}, async () => {
  const database = createDatabase({
    provider: createMongoProvider({
      uri: mongoUri,
      databaseName,
    }),
  })
  try {
    await database.connect()
    const contract = await verifyLedgerExecutionRepositoryContract({
      executionRepository: createLedgerExecutionRepository({ database }),
      database,
      environment: "testnet",
    })
    if (!contract.record.id) {
      throw new Error("MongoDB Ledger repository contract did not return a stable execution ID")
    }
  } finally {
    await database.close()
  }
})
