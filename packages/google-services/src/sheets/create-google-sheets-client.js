const SHEETS_ENDPOINT = "https://sheets.googleapis.com/v4/spreadsheets"
const REQUEST_TIMEOUT_MS = 15_000

export class GoogleSheetsApiError extends Error {
  constructor({ code, status = 0, outcome = "failed" }) {
    super("The Google Sheets API request could not be completed.")
    this.name = "GoogleSheetsApiError"
    this.code = code
    this.status = status
    this.outcome = outcome
  }
}

function requireString({ value, name }) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`${name} is required.`)
  }
  return value
}

function isValidCellValue(value) {
  return value === null || typeof value === "string"
    || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))
}

function isValidReadMatrix(values) {
  return Array.isArray(values)
    && values.every((row) => Array.isArray(row) && row.every(isValidCellValue))
}

function validateValues({ values }) {
  const validRow = (row) => Array.isArray(row) && row.length > 0 && row.every(isValidCellValue)
  if (!Array.isArray(values) || values.length === 0 || !values.every(validRow)) {
    throw new TypeError("Google Sheets values must be a non-empty two-dimensional matrix of scalar cell values.")
  }
}

function createValuesUrl({ spreadsheetId, range, action, query }) {
  const encodedId = encodeURIComponent(spreadsheetId)
  const encodedRange = encodeURIComponent(range)
  const suffix = action === "append" ? ":append" : ""
  const url = new URL(`${SHEETS_ENDPOINT}/${encodedId}/values/${encodedRange}${suffix}`)
  for (const [name, value] of Object.entries(query)) {
    url.searchParams.set(name, value)
  }
  return url
}

function validateResponse({ payload, response, isMutation }) {
  if (!response.ok) {
    throw new GoogleSheetsApiError({
      code: "google_sheets_request_failed",
      status: response.status,
      outcome: response.status >= 500 ? "unknown" : "failed",
    })
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new GoogleSheetsApiError({
      code: "google_sheets_response_invalid",
      status: response.status,
      outcome: isMutation ? "unknown" : "failed",
    })
  }
  return payload
}

async function requestGoogleSheets({ fetchImpl, input }) {
  const { accessToken, spreadsheetId, range, method, action, values, query } = input
  requireString({ value: accessToken,
name: "Google access token" })
  requireString({ value: spreadsheetId,
name: "Google spreadsheet ID" })
  requireString({ value: range,
name: "Google Sheets A1 range" })
  const isMutation = method !== "GET"
  if (isMutation) {
    validateValues({ values })
  }
  let response
  try {
    const request = new Request(createValuesUrl({ spreadsheetId,
range,
action,
query }), {
      method,
      headers: {
        authorization: `Bearer ${accessToken}`,
        ...(isMutation ? { "content-type": "application/json" } : {}),
      },
      ...(isMutation ? { body: JSON.stringify({ values }) } : {}),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    response = await fetchImpl(request)
  } catch {
    throw new GoogleSheetsApiError({
      code: "google_sheets_network_outcome_unknown",
      outcome: isMutation ? "unknown" : "failed",
    })
  }
  let payload
  try {
    payload = await response.json()
  } catch {
    throw new GoogleSheetsApiError({
      code: "google_sheets_response_invalid",
      status: response.status,
      outcome: isMutation ? "unknown" : "failed",
    })
  }
  return validateResponse({ payload,
response,
isMutation })
}

function validateReadPayload({ payload }) {
  const validRange = payload.range === undefined
    || (typeof payload.range === "string" && payload.range.trim() !== "")
  const validDimension = payload.majorDimension === undefined
    || ["ROWS", "COLUMNS"].includes(payload.majorDimension)
  const validValues = payload.values === undefined || isValidReadMatrix(payload.values)
  if (!validRange || !validDimension || !validValues) {
    throw new GoogleSheetsApiError({
      code: "google_sheets_response_invalid",
      outcome: "failed",
    })
  }
}

function normalizeRead({ payload, range }) {
  validateReadPayload({ payload })
  return Object.freeze({
    range: payload.range ?? range,
    majorDimension: payload.majorDimension ?? "ROWS",
    values: payload.values ?? [],
  })
}

function normalizeMutation({ payload }) {
  if (typeof payload.updatedRange !== "string") {
    throw new GoogleSheetsApiError({ code: "google_sheets_response_invalid",
outcome: "unknown" })
  }
  return Object.freeze({
    updatedRange: payload.updatedRange,
    updatedRows: Number.isSafeInteger(payload.updatedRows) ? payload.updatedRows : 0,
    updatedColumns: Number.isSafeInteger(payload.updatedColumns) ? payload.updatedColumns : 0,
    updatedCells: Number.isSafeInteger(payload.updatedCells) ? payload.updatedCells : 0,
  })
}

function normalizeAppend({ payload }) {
  const {updates} = payload
  if (!updates || typeof updates.updatedRange !== "string") {
    throw new GoogleSheetsApiError({ code: "google_sheets_response_invalid",
outcome: "unknown" })
  }
  return Object.freeze({
    tableRange: typeof payload.tableRange === "string" ? payload.tableRange : null,
    updatedRange: updates.updatedRange,
    updatedRows: Number.isSafeInteger(updates.updatedRows) ? updates.updatedRows : 0,
    updatedColumns: Number.isSafeInteger(updates.updatedColumns) ? updates.updatedColumns : 0,
    updatedCells: Number.isSafeInteger(updates.updatedCells) ? updates.updatedCells : 0,
  })
}

async function getValues({ fetchImpl, input }) {
  const { accessToken, spreadsheetId, range } = input
  const payload = await requestGoogleSheets({
    fetchImpl,
    input: {
      accessToken,
      spreadsheetId,
      range,
      method: "GET",
      action: "get",
      query: {},
    },
  })
  return normalizeRead({
    payload,
    range,
  })
}

async function updateValues({ fetchImpl, input }) {
  const { accessToken, spreadsheetId, range, values, valueInputOption = "USER_ENTERED" } = input
  requireString({
    value: valueInputOption,
    name: "Google Sheets value input option",
  })
  const payload = await requestGoogleSheets({
    fetchImpl,
    input: {
      accessToken,
      spreadsheetId,
      range,
      method: "PUT",
      action: "update",
      values,
      query: {
        valueInputOption,
      },
    },
  })
  return normalizeMutation({
    payload,
  })
}

async function appendValues({ fetchImpl, input }) {
  const {
    accessToken,
    spreadsheetId,
    range,
    values,
    valueInputOption = "USER_ENTERED",
    insertDataOption = "INSERT_ROWS",
  } = input
  requireString({
    value: valueInputOption,
    name: "Google Sheets value input option",
  })
  requireString({
    value: insertDataOption,
    name: "Google Sheets insert data option",
  })
  const payload = await requestGoogleSheets({
    fetchImpl,
    input: {
      accessToken,
      spreadsheetId,
      range,
      method: "POST",
      action: "append",
      values,
      query: {
        valueInputOption,
        insertDataOption,
      },
    },
  })
  return normalizeAppend({
    payload,
  })
}

/**
 * Create a dependency-free client for the Google Sheets values API.
 * The caller owns OAuth scopes, refresh-token storage and user authorization.
 *
 * @param {{fetchImpl?: typeof fetch}} [options]
 */
export function createGoogleSheetsClient({ fetchImpl = fetch } = {}) {
  if (typeof fetchImpl !== "function") {
    throw new TypeError("fetchImpl must be a function.")
  }
  return Object.freeze({
    getValues: (input) => getValues({
      fetchImpl,
      input,
    }),
    updateValues: (input) => updateValues({
      fetchImpl,
      input,
    }),
    appendValues: (input) => appendValues({
      fetchImpl,
      input,
    }),
  })
}
