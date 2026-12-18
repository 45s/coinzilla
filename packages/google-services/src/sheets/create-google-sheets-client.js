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

function requireString(value, name) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`${name} is required.`)
  }
  return value
}

function isCellValue(value) {
  return value === null || typeof value === "string" || typeof value === "boolean"
    || (typeof value === "number" && Number.isFinite(value))
}

function validateValues(values) {
  if (!Array.isArray(values) || values.length === 0
    || values.some((row) => !Array.isArray(row) || row.length === 0
      || row.some((value) => !isCellValue(value)))) {
    throw new TypeError("Google Sheets values must be a non-empty two-dimensional matrix of scalar cell values.")
  }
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

function createValuesUrl({ spreadsheetId, range, action, query }) {
  const encodedId = encodeURIComponent(spreadsheetId)
  const encodedRange = encodeURIComponent(range)
  const suffix = action === "append" ? ":append" : ""
  const url = new URL(`${SHEETS_ENDPOINT}/${encodedId}/values/${encodedRange}${suffix}`)
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value)
  return url
}

/**
 * Create a dependency-free client for the Google Sheets values API.
 * The caller owns OAuth scopes, refresh-token storage and user authorization.
 *
 * @param {{fetchImpl?: typeof fetch}} [options]
 */
export function createGoogleSheetsClient({ fetchImpl = fetch } = {}) {
  if (typeof fetchImpl !== "function") throw new TypeError("fetchImpl must be a function.")

  async function request({ accessToken, spreadsheetId, range, method, action, values, query }) {
    requireString(accessToken, "Google access token")
    requireString(spreadsheetId, "Google spreadsheet ID")
    requireString(range, "Google Sheets A1 range")
    const isMutation = method !== "GET"
    if (isMutation) validateValues(values)
    let response
    try {
      response = await fetchImpl(createValuesUrl({ spreadsheetId, range, action, query }), {
        method,
        headers: {
          authorization: `Bearer ${accessToken}`,
          ...(isMutation ? { "content-type": "application/json" } : {}),
        },
        ...(isMutation ? { body: JSON.stringify({ values }) } : {}),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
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
    return validateResponse({ payload, response, isMutation })
  }

  return Object.freeze({
    async getValues({ accessToken, spreadsheetId, range }) {
      const payload = await request({
        accessToken,
        spreadsheetId,
        range,
        method: "GET",
        action: "get",
        query: {},
      })
      return Object.freeze({
        range: typeof payload.range === "string" ? payload.range : range,
        majorDimension: typeof payload.majorDimension === "string" ? payload.majorDimension : "ROWS",
        values: Array.isArray(payload.values) ? payload.values : [],
      })
    },

    async updateValues({ accessToken, spreadsheetId, range, values, valueInputOption = "USER_ENTERED" }) {
      requireString(valueInputOption, "Google Sheets value input option")
      const payload = await request({
        accessToken,
        spreadsheetId,
        range,
        method: "PUT",
        action: "update",
        values,
        query: { valueInputOption },
      })
      if (typeof payload.updatedRange !== "string") {
        throw new GoogleSheetsApiError({ code: "google_sheets_response_invalid", outcome: "unknown" })
      }
      return Object.freeze({
        updatedRange: payload.updatedRange,
        updatedRows: Number.isSafeInteger(payload.updatedRows) ? payload.updatedRows : 0,
        updatedColumns: Number.isSafeInteger(payload.updatedColumns) ? payload.updatedColumns : 0,
        updatedCells: Number.isSafeInteger(payload.updatedCells) ? payload.updatedCells : 0,
      })
    },

    async appendValues({
      accessToken,
      spreadsheetId,
      range,
      values,
      valueInputOption = "USER_ENTERED",
      insertDataOption = "INSERT_ROWS",
    }) {
      requireString(valueInputOption, "Google Sheets value input option")
      requireString(insertDataOption, "Google Sheets insert data option")
      const payload = await request({
        accessToken,
        spreadsheetId,
        range,
        method: "POST",
        action: "append",
        values,
        query: { valueInputOption, insertDataOption },
      })
      const updates = payload.updates
      if (!updates || typeof updates.updatedRange !== "string") {
        throw new GoogleSheetsApiError({ code: "google_sheets_response_invalid", outcome: "unknown" })
      }
      return Object.freeze({
        tableRange: typeof payload.tableRange === "string" ? payload.tableRange : null,
        updatedRange: updates.updatedRange,
        updatedRows: Number.isSafeInteger(updates.updatedRows) ? updates.updatedRows : 0,
        updatedColumns: Number.isSafeInteger(updates.updatedColumns) ? updates.updatedColumns : 0,
        updatedCells: Number.isSafeInteger(updates.updatedCells) ? updates.updatedCells : 0,
      })
    },
  })
}
