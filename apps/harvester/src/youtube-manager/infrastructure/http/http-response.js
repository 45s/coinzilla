export function applyResponseHeaders(response) {
  response.setHeader("content-type", "application/json; charset=utf-8")
  response.setHeader("cache-control", "no-store")
  response.setHeader("x-content-type-options", "nosniff")
  response.setHeader("referrer-policy", "no-referrer")
}

export function sendJson({ request, response, statusCode, body, headers = {} }) {
  applyResponseHeaders(response)
  for (const [name, value] of Object.entries(headers)) {response.setHeader(name, value)}
  response.writeHead(statusCode)
  response.end(request.method === "HEAD" ? undefined : JSON.stringify(body))
}

export function sendError({ request, response, statusCode, code, message, reason, headers }) {
  sendJson({ request,
response,
statusCode,
headers,
body: { error: {
  code,
  message,
  ...(typeof reason === "string" && reason.trim() !== "" ? { reason } : {}),
} } })
}

export function sendRedirect({ response, location }) {
  response.setHeader("cache-control", "no-store")
  response.setHeader("referrer-policy", "no-referrer")
  response.setHeader("location", location)
  response.writeHead(303)
  response.end()
}

export function corsHeaders({ origin, allowedOrigins }) {
  if (!allowedOrigins.includes(origin)) {return {}}
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-credentials": "true",
    "access-control-allow-methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS",
    "access-control-allow-headers": "content-type, x-csrf-token",
    "access-control-max-age": "600",
    vary: "Origin",
  }
}

export function sendNoContent({ response, headers = {} }) {
  applyResponseHeaders(response)
  for (const [name, value] of Object.entries(headers)) {
    response.setHeader(name, value)
  }
  response.writeHead(204)
  response.end()
}


export function sendNotFound({ request, response, allowedOrigins }) {
  sendError({
    request,
    response,
    statusCode: 404,
    code: "NOT_FOUND",
    message: "The requested resource was not found.",
    headers: corsHeaders({
      origin: request.headers.origin,
      allowedOrigins,
    }),
  })
}

export function sendMethodNotAllowed({ request, response, allow, allowedOrigins }) {
  sendError({
    request,
    response,
    statusCode: 405,
    code: "METHOD_NOT_ALLOWED",
    message: "The requested method is not supported.",
    headers: {
      allow,
      ...corsHeaders({
        origin: request.headers.origin,
        allowedOrigins,
      }),
    },
  })
}
