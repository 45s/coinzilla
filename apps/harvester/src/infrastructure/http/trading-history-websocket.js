import { createHash } from "node:crypto"
import { HARVESTER_EVENT_NAMES } from "../../application/events/event-names.js"
import { consumeWebSocketFrames, encodeWebSocketFrame } from "./trading-history-websocket-frame.js"
import { isLocalDashboardOrigin } from "./is-local-dashboard-origin.js"
import { sendInitialExchangeAccountSnapshot, subscribeToExchangeAccountUpdates } from "./trading-history-websocket-account-snapshots.js"
import { createBotsSnapshotCoordinator, subscribeToBotsUpdates, subscribeToScenarioRunnerUpdates } from "./trading-history-websocket-bots.js"

const WEBSOCKET_PATH = "/api/v1/trading/events"
const WEBSOCKET_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
const HEARTBEAT_INTERVAL_MS = 30_000
const MAX_CONNECTIONS = 32
const MAX_FRAME_BYTES = 1024
// One complete snapshot may be large; keep the application message cap explicit and bounded.
const MAX_MESSAGE_BYTES = 1024 * 1024
const MAX_BUFFERED_BYTES = 2 * 1024 * 1024
const HISTORY_UPDATED_EVENT = "trading-history.updated"
const SCENARIO_RUN_UPDATED_EVENT = "scenario-run.updated"
const ALLOWED_RESOURCES = new Set(["orders", "fills", "commissions"])

function sendJson({ client, message } = {}) {
  if (client.closed || client.socket.destroyed || !client.socket.writable) {
    return false
  }
  let frame
  try {
    const serialized = JSON.stringify(message)
    if (typeof serialized !== "string") {
      throw new TypeError("WebSocket messages must serialize to JSON text.")
    }
    const payloadBytes = Buffer.byteLength(serialized, "utf8")
    if (payloadBytes > MAX_MESSAGE_BYTES) {
      closeClient({
        client,
        code: 1009,
        reason: "WebSocket message exceeds the 1 MiB limit.",
      })
      return false
    }
    const payload = Buffer.from(serialized, "utf8")
    frame = encodeWebSocketFrame({
      opcode: 0x1,
      payload,
    })
  } catch {
    closeClient({
      client,
      code: 1011,
      reason: "Unable to encode a WebSocket message.",
    })
    return false
  }
  if (client.socket.writableLength + frame.length > MAX_BUFFERED_BYTES) {
    closeClient({
      client,
      code: 1013,
      reason: "Client is not keeping up.",
    })
    return false
  }
  try {
    return client.socket.write(frame)
  } catch {
    closeClient({
      client,
      code: 1011,
      reason: "Unable to write a WebSocket message.",
    })
    return false
  }
}

function closeClient({ client, code = 1000, reason = "" } = {}) {
  if (client.closed) {
    return
  }
  client.closed = true
  clearInterval(client.heartbeatTimer)
  const reasonBytes = Buffer.from(reason, "utf8").subarray(0, 123)
  const payload = Buffer.alloc(2 + reasonBytes.length)
  payload.writeUInt16BE(code, 0)
  reasonBytes.copy(payload, 2)
  try {
    if (!client.socket.destroyed && client.socket.writable) {
      client.socket.end(encodeWebSocketFrame({
        opcode: 0x8,
        payload,
      }))
    }
  } catch {
    client.socket.destroy()
  } finally {
    client.clients.delete(client)
  }
}

/**
 * Send a small control frame without allowing a socket failure to escape its client.
 */
function sendControlFrame({ client, opcode, payload = Buffer.alloc(0) } = {}) {
  if (client.closed || client.socket.destroyed || !client.socket.writable) {
    return false
  }
  try {
    return client.socket.write(encodeWebSocketFrame({
      opcode,
      payload,
    }))
  } catch {
    closeClient({
      client,
      code: 1011,
      reason: "Unable to write a WebSocket control frame.",
    })
    return false
  }
}

function startHeartbeat(client) {
  client.heartbeatTimer = setInterval(() => {
    if (client.awaitingPong) {
      closeClient({
        client,
        code: 1001,
        reason: "Heartbeat timed out.",
      })
      return
    }
    client.awaitingPong = true
    sendControlFrame({
      client,
      opcode: 0x9,
    })
  }, HEARTBEAT_INTERVAL_MS)
  client.heartbeatTimer.unref?.()
}

function handleClientFrame({ client, frame } = {}) {
  if (frame.opcode === 0x8) {
    closeClient({
      client,
    })
    return
  }
  if (frame.opcode === 0x9) {
    if (!client.closed) {
      sendControlFrame({
        client,
        opcode: 0xa,
        payload: frame.payload,
      })
    }
    return
  }
  if (frame.opcode === 0xa) {
    client.awaitingPong = false
    return
  }
  closeClient({
    client,
    code: 1008,
    reason: "Client messages are not supported.",
  })
}

function handleSocketData({ client, chunk } = {}) {
  const result = consumeWebSocketFrames({
    buffer: client.buffer,
    chunk,
    maxFrameBytes: MAX_FRAME_BYTES,
  })
  if (result.error) {
    closeClient({
      client,
      code: 1002,
      reason: "Invalid WebSocket frame.",
    })
    return
  }
  client.buffer = result.buffer
  for (const frame of result.frames) {
    handleClientFrame({
      client,
      frame,
    })
    if (client.closed) {
      return
    }
  }
}

function rejectUpgrade({ socket, status = 400 } = {}) {
  const reasons = {
    403: "Forbidden",
    404: "Not Found",
    503: "Service Unavailable",
  }
  const reason = reasons[status] ?? "Bad Request"
  socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
}

function isUpgradeRequest(request) {
  const connection = String(request.headers.connection ?? "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
  return request.method === "GET"
    && request.headers.upgrade?.toLowerCase() === "websocket"
    && connection.includes("upgrade")
    && request.headers["sec-websocket-version"] === "13"
}

function createClient({ socket, clients } = {}) {
  const client = {
    socket,
    clients,
    buffer: Buffer.alloc(0),
    awaitingPong: false,
    heartbeatTimer: null,
    closed: false,
  }
  startHeartbeat(client)
  clients.add(client)
  socket.on("data", (chunk) => handleSocketData({
    client,
    chunk,
  }))
  socket.once("close", () => closeClient({
    client,
  }))
  socket.once("error", () => closeClient({
    client,
    code: 1011,
    reason: "Connection error.",
  }))
  return client
}

function getUpgradeKey({ request, socket, clients } = {}) {
  let url
  try {
    url = new URL(request.url ?? "/", "http://127.0.0.1")
  } catch {
    rejectUpgrade({
      socket,
    })
    return null
  }
  if (request.headers.origin && !isLocalDashboardOrigin(request.headers.origin)) {
    rejectUpgrade({
      socket,
      status: 403,
    })
    return null
  }
  if (url.pathname !== WEBSOCKET_PATH) {
    rejectUpgrade({
      socket,
      status: 404,
    })
    return null
  }
  if (!isUpgradeRequest(request)) {
    rejectUpgrade({
      socket,
    })
    return null
  }
  if (clients.size >= MAX_CONNECTIONS) {
    rejectUpgrade({
      socket,
      status: 503,
    })
    return null
  }
  const key = request.headers["sec-websocket-key"]
  const decodedKey = typeof key === "string"
    ? Buffer.from(key, "base64")
    : Buffer.alloc(0)
  if (decodedKey.length !== 16 || decodedKey.toString("base64") !== key) {
    rejectUpgrade({
      socket,
    })
    return null
  }
  return key
}

function writeUpgradeResponse({ socket, key } = {}) {
  const accept = createHash("sha1")
    .update(key + WEBSOCKET_GUID)
    .digest("base64")
  socket.write([
    "HTTP/1.1 101 Switching Protocols",
    "Upgrade: websocket",
    "Connection: Upgrade",
    `Sec-WebSocket-Accept: ${accept}`,
    "",
    "",
  ].join("\r\n"))
}

function handleUpgrade({ request, socket, head, clients, exchangeAccounts, requestBotsSnapshot } = {}) {
  const key = getUpgradeKey({
    request,
    socket,
    clients,
  })
  if (!key) {
    return
  }
  try {
    writeUpgradeResponse({
      socket,
      key,
    })
  } catch {
    socket.destroy()
    return
  }
  const client = createClient({
    socket,
    clients,
  })
  sendInitialExchangeAccountSnapshot({
    client,
    exchangeAccounts,
    sendJson,
    closeClient,
  })
  requestBotsSnapshot?.({ type: "bots.snapshot" })
  if (head.length > 0) {
    handleSocketData({
      client,
      chunk: head,
    })
  }
}

function broadcastHistoryUpdate({ clients, event } = {}) {
  const requestedResources = Array.isArray(event?.data?.resources)
    ? event.data.resources
    : []
  const resources = [...new Set(requestedResources)]
    .filter((resource) => ALLOWED_RESOURCES.has(resource))
    .sort()
  if (resources.length === 0) {
    return
  }
  const message = {
    type: "trading-history.updated",
    resources,
  }
  for (const client of clients) {
    sendJson({
      client,
      message,
    })
  }
}

function subscribeToHistoryUpdates({ eventBus, clients } = {}) {
  if (!eventBus || typeof eventBus.subscribe !== "function") {
    throw new TypeError("Trading-history WebSocket requires an EventBus subscription.")
  }
  const result = eventBus.subscribe({
    name: HISTORY_UPDATED_EVENT,
    handler: (event) => broadcastHistoryUpdate({
      clients,
      event,
    }),
  })
  if (result?.ok !== true || typeof result.subscription?.unsubscribe !== "function") {
    throw new TypeError("Trading-history WebSocket could not subscribe to persisted-history notifications.")
  }
  return result.subscription
}

function subscribeToWebSocketUpdates({
  eventBus,
  clients,
  exchangeAccounts,
  subscribeExchangeAccountUpdates,
  operator,
} = {}) {
  const historySubscription = subscribeToHistoryUpdates({
    eventBus,
    clients,
  })
  let scenarioRunnerSubscription
  const botsCoordinator = operator
    ? createBotsSnapshotCoordinator({
      operator,
      clients,
      sendJson,
    })
    : null
  let botsSubscriptions = []
  let accountSubscriptions
  try {
    scenarioRunnerSubscription = subscribeToScenarioRunnerUpdates({
      eventBus,
      clients,
      sendJson,
    })
    if (botsCoordinator) {
      botsSubscriptions = subscribeToBotsUpdates({
        eventBus,
        requestSnapshot: botsCoordinator.requestSnapshot,
      })
    }
    accountSubscriptions = subscribeToExchangeAccountUpdates({
      eventBus,
      clients,
      exchangeAccounts,
      subscribeExchangeAccountUpdates,
      sendJson,
    })
  } catch (error) {
    historySubscription.unsubscribe()
    scenarioRunnerSubscription?.unsubscribe()
    for (const botsSubscription of botsSubscriptions) {
      botsSubscription.unsubscribe()
    }
    accountSubscriptions?.unsubscribe()
    throw error
  }
  return {
    historySubscription,
    scenarioRunnerSubscription,
    botsCoordinator,
    botsSubscriptions,
    accountSubscriptions,
  }
}

/**
 * Attach the local trading-history WebSocket endpoint to the existing HTTP server.
 *
 * The socket carries persisted-history invalidation hints, read-only provider account snapshots,
 * and versioned Bots snapshots from the application-owned operator facade.
 * Account readers are sampled on initial connection and after account-monitor notifications.
 * Bots readers are sampled on connect and after application/runtime invalidation events.
 * Failed reads remain explicit and never become fabricated empty snapshots.
 * An empty provider list is a valid snapshot for a Harvester with no active accounts.
 *
 * @param {{server?: object, servers?: object[], eventBus: object, operator?: object}} input
 * @returns {Readonly<{close: () => Promise<void>}>}
 */
export function attachTradingHistoryWebSocket({ server, servers, eventBus, exchangeAccounts = [], subscribeExchangeAccountUpdates, operator } = {}) {
  const attachedServers = Array.isArray(servers) ? [...new Set(servers)] : [server]
  if (attachedServers.length === 0 || attachedServers.some((entry) => (
    !entry || typeof entry.on !== "function" || typeof entry.off !== "function"
  ))) {
    throw new TypeError("Trading-history WebSocket requires the existing HTTP server or loopback server pair.")
  }
  const clients = new Set()
  const subscriptions = subscribeToWebSocketUpdates({
    eventBus,
    clients,
    exchangeAccounts,
    subscribeExchangeAccountUpdates,
    operator,
  })
  const onUpgrade = (...upgradeArguments) => {
    const [request, socket, head] = upgradeArguments
    handleUpgrade({
      request,
      socket,
      head,
      clients,
      exchangeAccounts,
      requestBotsSnapshot: subscriptions.botsCoordinator?.requestSnapshot,
    })
  }
  for (const attachedServer of attachedServers) {
    attachedServer.on("upgrade", onUpgrade)
  }
  return Object.freeze({
    close: async () => {
      for (const attachedServer of attachedServers) {
        attachedServer.off("upgrade", onUpgrade)
      }
      subscriptions.historySubscription.unsubscribe()
      subscriptions.scenarioRunnerSubscription?.unsubscribe()
      for (const botsSubscription of subscriptions.botsSubscriptions) {
        botsSubscription.unsubscribe()
      }
      for (const accountSubscription of subscriptions.accountSubscriptions) {
        accountSubscription.unsubscribe()
      }
      for (const client of [...clients]) {
        closeClient({
          client,
          code: 1001,
          reason: "Harvester is shutting down.",
        })
      }
    },
  })
}
