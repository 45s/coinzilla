import assert from "node:assert/strict"
import test from "node:test"
import { createGoogleSheetsClient, GoogleSheetsApiError } from "./create-google-sheets-client.js"

test("reads values from the official Google Sheets API using bearer authentication", async () => {
  let request
  const client = createGoogleSheetsClient({
    fetchImpl: async (url, options) => {
      request = { url: url.toString(), options }
      return new Response(JSON.stringify({ range: "Sheet1!A1:B2", majorDimension: "ROWS", values: [["a", "b"], ["c", "d"]] }), { status: 200 })
    },
  })
  const result = await client.getValues({
    accessToken: "access-token",
    spreadsheetId: "spreadsheet/id",
    range: "Sheet1!A1:B2",
  })
  assert.equal(request.url, "https://sheets.googleapis.com/v4/spreadsheets/spreadsheet%2Fid/values/Sheet1!A1%3AB2", "Spreadsheet IDs and A1 ranges must be encoded as path segments.")
  assert.equal(request.options.headers.authorization, "Bearer access-token", "OAuth credentials must be sent as a bearer header.")
  assert.deepEqual(result.values, [["a", "b"], ["c", "d"]], "The client must return the Sheets values matrix.")
})

test("updates and appends values with explicit API options", async () => {
  const requests = []
  const client = createGoogleSheetsClient({
    fetchImpl: async (url, options) => {
      requests.push({ url: url.toString(), options })
      const result = options.method === "POST"
        ? { updates: { updatedRange: "Sheet1!A2:B2", updatedRows: 1, updatedColumns: 2, updatedCells: 2 } }
        : { updatedRange: "Sheet1!A1:B1", updatedRows: 1, updatedColumns: 2, updatedCells: 2 }
      return new Response(JSON.stringify(result), { status: 200 })
    },
  })
  const values = [["one", 2]]
  await client.updateValues({ accessToken: "token", spreadsheetId: "sheet-id", range: "Sheet1!A1:B1", values })
  await client.appendValues({ accessToken: "token", spreadsheetId: "sheet-id", range: "Sheet1!A:B", values })
  assert.equal(requests[0].options.method, "PUT", "A1 range updates must use the Sheets values update endpoint.")
  assert.equal(new URL(requests[0].url).searchParams.get("valueInputOption"), "USER_ENTERED", "Updates must make value interpretation explicit.")
  assert.deepEqual(JSON.parse(requests[0].options.body).values, values, "Update requests must send the supplied values matrix.")
  assert.equal(requests[1].options.method, "POST", "Appending rows must use the Sheets values append endpoint.")
  assert.equal(new URL(requests[1].url).searchParams.get("insertDataOption"), "INSERT_ROWS", "Append requests must default to inserting rows.")
})

test("rejects invalid inputs before network access and redacts ambiguous failures", async () => {
  let called = false
  const client = createGoogleSheetsClient({
    fetchImpl: async () => {
      called = true
      return new Response("{}", { status: 200 })
    },
  })
  await assert.rejects(client.getValues({ accessToken: "", spreadsheetId: "sheet", range: "A1" }), TypeError, "Missing OAuth credentials must fail before network access.")
  await assert.rejects(client.updateValues({ accessToken: "token", spreadsheetId: "sheet", range: "A1", values: [] }), TypeError, "An empty update matrix must be rejected.")
  assert.equal(called, false, "Invalid requests must not contact Google.")
  const offline = createGoogleSheetsClient({
    fetchImpl: async () => { throw new Error("private network details and token") },
  })
  await assert.rejects(offline.appendValues({
    accessToken: "secret-token",
    spreadsheetId: "sheet",
    range: "A:A",
    values: [["value"]],
  }), (error) => error instanceof GoogleSheetsApiError
    && error.outcome === "unknown"
    && !error.message.includes("private network details")
    && !error.message.includes("secret-token"),
  "An interrupted append must be classified as unknown and must not leak request or network details.")
})

test("maps definite provider rejection and malformed success responses", async () => {
  const rejected = createGoogleSheetsClient({
    fetchImpl: async () => new Response(JSON.stringify({ error: { code: 403, message: "private detail" } }), { status: 403 }),
  })
  await assert.rejects(rejected.getValues({ accessToken: "token", spreadsheetId: "sheet", range: "A1" }), (error) => (
    error instanceof GoogleSheetsApiError && error.status === 403 && error.outcome === "failed" && !error.message.includes("private detail")
  ), "Definite Google rejections must be safe, typed failures.")
  const malformed = createGoogleSheetsClient({
    fetchImpl: async () => new Response(JSON.stringify({ unexpected: true }), { status: 200 }),
  })
  await assert.rejects(malformed.getValues({ accessToken: "token", spreadsheetId: "sheet", range: "A1" }), /response/, "Malformed successful responses must not be reported as valid Sheets data.")
})
