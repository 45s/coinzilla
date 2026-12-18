import assert from "node:assert/strict"
import test from "node:test"
import { createGoogleSheetsClient, GoogleSheetsApiError } from "../index.js"

test("reads values from the official Google Sheets API using bearer authentication", async () => {
  let request
  const client = createGoogleSheetsClient({
    fetchImpl: async (incomingRequest) => {
      request = incomingRequest
      return new Response(JSON.stringify({ range: "Sheet1!A1:B2",
majorDimension: "ROWS",
values: [["a", "b"], ["c", "d"]] }), { status: 200 })
    },
  })
  const result = await client.getValues({ accessToken: "access-token",
spreadsheetId: "spreadsheet/id",
range: "Sheet1!A1:B2" })
  assert.equal(request.url, "https://sheets.googleapis.com/v4/spreadsheets/spreadsheet%2Fid/values/Sheet1!A1%3AB2", "Spreadsheet IDs and A1 ranges must be encoded as path segments.")
  assert.equal(request.headers.get("authorization"), "Bearer access-token", "OAuth credentials must be sent as a bearer header.")
  assert.deepEqual(result.values, [["a", "b"], ["c", "d"]], "The client must return the Sheets values matrix.")
  assert.equal(result.majorDimension, "ROWS", "The API's row-oriented result must be preserved.")
})

test("updates and appends values with explicit API options", async () => {
  const requests = []
  const client = createGoogleSheetsClient({
    fetchImpl: async (request) => {
      requests.push(request)
      const result = request.method === "POST"
        ? { tableRange: "Sheet1!A1:B1",
updates: { updatedRange: "Sheet1!A2:B2",
updatedRows: 1,
updatedColumns: 2,
updatedCells: 2 } }
        : { updatedRange: "Sheet1!A1:B1",
updatedRows: 1,
updatedColumns: 2,
updatedCells: 2 }
      return new Response(JSON.stringify(result), { status: 200 })
    },
  })
  const values = [["one", 2, true, null]]
  await client.updateValues({ accessToken: "token",
spreadsheetId: "sheet-id",
range: "Sheet1!A1:D1",
values })
  await client.appendValues({ accessToken: "token",
spreadsheetId: "sheet-id",
range: "Sheet1!A:D",
values })
  assert.equal(requests[0].method, "PUT", "A1 range updates must use the Sheets values update endpoint.")
  assert.equal(new URL(requests[0].url).searchParams.get("valueInputOption"), "USER_ENTERED", "Updates must default to explicit user-entered value interpretation.")
  assert.deepEqual(JSON.parse(await requests[0].clone().text()).values, values, "Update requests must send the supplied values matrix.")
  assert.equal(requests[1].method, "POST", "Appending rows must use the Sheets values append endpoint.")
  assert.equal(new URL(requests[1].url).searchParams.get("insertDataOption"), "INSERT_ROWS", "Append requests must default to inserting rows.")
  assert.equal(new URL(requests[1].url).searchParams.get("valueInputOption"), "USER_ENTERED", "Append requests must default to explicit user-entered value interpretation.")
})

test("rejects invalid configuration, credentials, ranges and value matrices before network access", async () => {
  assert.throws(() => createGoogleSheetsClient({ fetchImpl: {} }), /fetchImpl/, "A non-function fetch adapter must be rejected.")
  let called = false
  const client = createGoogleSheetsClient({
    fetchImpl: async () => {
      called = true
      return new Response("{}", { status: 200 })
    },
  })
  await assert.rejects(client.getValues({ accessToken: "",
spreadsheetId: "sheet",
range: "A1" }), TypeError, "Missing OAuth credentials must fail before network access.")
  await assert.rejects(client.getValues({ accessToken: "token",
spreadsheetId: "",
range: "A1" }), TypeError, "A missing spreadsheet ID must be rejected.")
  await assert.rejects(client.getValues({ accessToken: "token",
spreadsheetId: "sheet",
range: "" }), TypeError, "A missing A1 range must be rejected.")
  for (const values of [[], {}, [[]], [["valid", {}]], [["valid", Number.NaN]], [["valid", Number.POSITIVE_INFINITY]]]) {
    await assert.rejects(client.updateValues({ accessToken: "token",
spreadsheetId: "sheet",
range: "A1",
values }), TypeError,
      "Invalid or empty cell matrices must be rejected before network access.")
  }
  assert.equal(called, false, "Invalid requests must not contact Google.")
})

test("classifies read and write network failures without leaking secrets", async () => {
  const offline = createGoogleSheetsClient({
    fetchImpl: async () => { throw new Error("private network details and token") },
  })
  await assert.rejects(offline.getValues({ accessToken: "secret-token",
spreadsheetId: "sheet",
range: "A1" }), (error) => (
    error instanceof GoogleSheetsApiError && error.outcome === "failed"
      && !error.message.includes("private network details") && !error.message.includes("secret-token")
  ), "Read transport errors must be redacted and classified as failures.")
  await assert.rejects(offline.appendValues({ accessToken: "secret-token",
spreadsheetId: "sheet",
range: "A:A",
values: [["value"]] }), (error) => (
    error instanceof GoogleSheetsApiError && error.outcome === "unknown"
      && !error.message.includes("private network details") && !error.message.includes("secret-token")
  ), "An interrupted append must be classified as unknown and must not leak request or network details.")
})

test("maps definite rejections, server ambiguity and malformed JSON responses", async () => {
  const rejected = createGoogleSheetsClient({
    fetchImpl: async () => new Response(JSON.stringify({ error: { code: 403,
message: "private detail" } }), { status: 403 }),
  })
  await assert.rejects(rejected.getValues({ accessToken: "token",
spreadsheetId: "sheet",
range: "A1" }), (error) => (
    error instanceof GoogleSheetsApiError && error.status === 403 && error.outcome === "failed" && !error.message.includes("private detail")
  ), "Definite Google rejections must be safe, typed failures.")
  const serverError = createGoogleSheetsClient({
    fetchImpl: async () => new Response(JSON.stringify({ error: { code: 503 } }), { status: 503 }),
  })
  await assert.rejects(serverError.updateValues({ accessToken: "token",
spreadsheetId: "sheet",
range: "A1",
values: [["x"]] }), (error) => (
    error instanceof GoogleSheetsApiError && error.status === 503 && error.outcome === "unknown"
  ), "A server failure during a write must be treated as an ambiguous outcome.")
  const malformed = createGoogleSheetsClient({
    fetchImpl: async () => new Response("not-json", { status: 200 }),
  })
  await assert.rejects(malformed.getValues({ accessToken: "token",
spreadsheetId: "sheet",
range: "A1" }), (error) => (
    error instanceof GoogleSheetsApiError && error.code === "google_sheets_response_invalid"
  ), "Malformed successful responses must not be reported as valid Sheets data.")
})

test("normalizes successful mutation metadata when Google omits optional counts", async () => {
  const client = createGoogleSheetsClient({
    fetchImpl: async (request) => new Response(JSON.stringify(
      request.method === "POST"
        ? { updates: { updatedRange: "Sheet1!A2:A2" } }
        : { updatedRange: "Sheet1!A1:A1" },
    ), { status: 200 }),
  })
  assert.deepEqual(await client.updateValues({ accessToken: "token",
spreadsheetId: "sheet",
range: "A1",
values: [["x"]] }), {
    updatedRange: "Sheet1!A1:A1",
updatedRows: 0,
updatedColumns: 0,
updatedCells: 0,
  }, "Missing update counts must normalize to zero.")
  assert.deepEqual(await client.appendValues({ accessToken: "token",
spreadsheetId: "sheet",
range: "A:A",
values: [["x"]] }), {
    tableRange: null,
updatedRange: "Sheet1!A2:A2",
updatedRows: 0,
updatedColumns: 0,
updatedCells: 0,
  }, "Missing append metadata must normalize without inventing a table range or counts.")
  const nullPayload = createGoogleSheetsClient({
    fetchImpl: async () => new Response("null", { status: 200 }),
  })
  await assert.rejects(nullPayload.getValues({ accessToken: "token",
spreadsheetId: "sheet",
range: "A1" }), (error) => (
    error instanceof GoogleSheetsApiError && error.code === "google_sheets_response_invalid"
  ), "A null response payload must be rejected.")
})

test("normalizes empty reads and rejects malformed mutation responses", async () => {
  const empty = createGoogleSheetsClient({
    fetchImpl: async () => new Response(JSON.stringify({}), { status: 200 }),
  })
  assert.deepEqual(await empty.getValues({ accessToken: "token",
spreadsheetId: "sheet",
range: "A1" }), {
    range: "A1",
    majorDimension: "ROWS",
    values: [],
  }, "An empty range must normalize to an empty row matrix.")
  await assert.rejects(empty.updateValues({ accessToken: "token",
spreadsheetId: "sheet",
range: "A1",
values: [["x"]] }), (error) => (
    error instanceof GoogleSheetsApiError && error.code === "google_sheets_response_invalid" && error.outcome === "unknown"
  ), "An update response without an updated range must remain ambiguous.")
  await assert.rejects(empty.appendValues({ accessToken: "token",
spreadsheetId: "sheet",
range: "A:A",
values: [["x"]] }), (error) => (
    error instanceof GoogleSheetsApiError && error.code === "google_sheets_response_invalid" && error.outcome === "unknown"
  ), "An append response without an updated range must remain ambiguous.")
  await assert.rejects(empty.updateValues({
    accessToken: "token",
spreadsheetId: "sheet",
range: "A1",
values: [["x"]],
valueInputOption: "",
  }), /value input option/, "An empty value input option must be rejected.")
  await assert.rejects(empty.appendValues({
    accessToken: "token",
spreadsheetId: "sheet",
range: "A:A",
values: [["x"]],
insertDataOption: "",
  }), /insert data option/, "An empty insert data option must be rejected.")
})


test("rejects malformed Google Sheets read matrices and metadata", async () => {
  const malformedPayloads = [
    { values: "not-a-matrix" },
    { values: [["valid", {}]] },
    { values: [["valid", Number.NaN]] },
    { values: [["valid", Number.POSITIVE_INFINITY]] },
    {
      majorDimension: "DIAGONAL",
      values: [["valid"]],
    },
    {
      range: 42,
      values: [["valid"]],
    },
  ]
  for (const payload of malformedPayloads) {
    const client = createGoogleSheetsClient({
      fetchImpl: async () => new Response(JSON.stringify(payload), { status: 200 }),
    })
    await assert.rejects(client.getValues({
      accessToken: "token",
      spreadsheetId: "sheet",
      range: "A1",
    }), (error) => (
      error instanceof GoogleSheetsApiError
        && error.code === "google_sheets_response_invalid"
        && error.outcome === "failed"
    ), "Malformed provider read values or metadata must be rejected as a typed read failure.")
  }
})
