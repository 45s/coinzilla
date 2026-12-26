import { corsHeaders, sendError } from "./http-response.js"

const MAX_PAIRING_BODY_BYTES = 4_096
const MAX_API_BODY_BYTES = 64 * 1_024

async function readJsonBody({ request, maxBytes = MAX_PAIRING_BODY_BYTES }) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > maxBytes) {
      const error = new Error("Request body is too large.")
      error.code = "BODY_TOO_LARGE"
      throw error
    }
    chunks.push(chunk)
  }
  if (size === 0) {
    const error = new Error("A JSON request body is required.")
    error.code = "INVALID_BODY"
    throw error
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"))
    if (!body || typeof body !== "object" || Array.isArray(body)) {throw new Error()}
    return body
  } catch {
    const error = new Error("A valid JSON object is required.")
    error.code = "INVALID_BODY"
    throw error
  }
}

export async function readPairingBody({ request, response, allowedOrigins }) {
  const headers = corsHeaders({ origin: request.headers.origin,
allowedOrigins })
  if (request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    sendError({ request,
response,
statusCode: 415,
code: "UNSUPPORTED_MEDIA_TYPE",
message: "A JSON request body is required.",
headers })
    return null
  }
  try {
    return await readJsonBody({ request,
maxBytes: MAX_PAIRING_BODY_BYTES })
  } catch (error) {
    const tooLarge = error.code === "BODY_TOO_LARGE"
    sendError({
      request,
response,
statusCode: tooLarge ? 413 : 400,
      code: tooLarge ? "BODY_TOO_LARGE" : "INVALID_REQUEST",
      message: tooLarge ? "The request body is too large." : "The pairing request is invalid.",
      headers,
    })
    return null
  }
}

export function hasValidPairingBody({ body }) {
  return Object.keys(body).length === 1
    && typeof body.pairingCode === "string"
    && body.pairingCode.length >= 32
    && body.pairingCode.length <= 512
}

export async function readApiJsonBody({ request, response, allowedOrigins }) {
  if (request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    sendError({
      request,
      response,
      statusCode: 415,
      code: "UNSUPPORTED_MEDIA_TYPE",
      message: "A JSON request body is required.",
      headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }),
    })
    return null
  }
  try {
    return await readJsonBody({ request,
maxBytes: MAX_API_BODY_BYTES })
  } catch (error) {
    sendError({
      request,
      response,
      statusCode: error.code === "BODY_TOO_LARGE" ? 413 : 400,
      code: error.code === "BODY_TOO_LARGE" ? "BODY_TOO_LARGE" : "INVALID_REQUEST",
      message: error.code === "BODY_TOO_LARGE" ? "The request body is too large." : "The request body is invalid.",
      headers: corsHeaders({ origin: request.headers.origin,
allowedOrigins }),
    })
    return null
  }
}
