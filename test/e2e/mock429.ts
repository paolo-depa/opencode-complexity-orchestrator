#!/usr/bin/env node
/*
 * Test helper ONLY: a fake OpenAI-compatible endpoint that always fails, so you can see how
 * OpenCode reports rate-limit and quota errors. It is not imported by the plugin.
 *
 * Run locally:  node test/e2e/mock429.ts
 *   MOCK_PORT=8099 MOCK_MODE=rate|quota MOCK_RETRY_AFTER=30 node test/e2e/mock429.ts
 * Point an OpenAI-compatible provider at http://127.0.0.1:8099/v1 and watch the gap lines it
 * prints. It binds to 127.0.0.1 only; stop it with Ctrl-C.
 */
import { createServer, type ServerResponse } from "node:http"

type Mode = "rate" | "quota"

const HOST = "127.0.0.1"
const DEFAULT_PORT = 8099

const ERROR_BODIES: Record<Mode, unknown> = {
  rate: {
    error: {
      message: "Rate limit reached",
      type: "rate_limit_exceeded",
      code: "rate_limit_exceeded",
    },
  },
  quota: {
    error: {
      message: "You exceeded your current quota",
      type: "insufficient_quota",
      code: "insufficient_quota",
    },
  },
}

const requestedMode = process.env.MOCK_MODE?.trim().toLowerCase()
const mode: Mode = requestedMode === "quota" ? "quota" : "rate"

const requestedPort = Number.parseInt(process.env.MOCK_PORT ?? "", 10)
const port = Number.isInteger(requestedPort) && requestedPort >= 0 && requestedPort <= 65535 ? requestedPort : DEFAULT_PORT

const retryAfter = process.env.MOCK_RETRY_AFTER?.trim() || undefined
const errorHeaders: Record<string, string> = retryAfter === undefined ? {} : { "retry-after": retryAfter }

let previousRequestAt: number | undefined

/** One line per request: ISO time, gap since the previous request, method, path and status. */
function log(method: string, path: string, status: number): void {
  const now = Date.now()
  const gap = previousRequestAt === undefined ? "-" : `${now - previousRequestAt}ms`
  previousRequestAt = now
  console.log(`${new Date(now).toISOString()}  ${gap.padStart(8)}  ${method.padEnd(6)} ${path}  ${status}`)
}

function send(res: ServerResponse, status: number, body: string, extraHeaders: Record<string, string> = {}): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body).toString(),
    ...extraHeaders,
  })
  res.end(body)
}

const server = createServer((req, res) => {
  const method = req.method ?? "GET"
  const rawUrl = req.url ?? "/"
  let path = rawUrl
  try {
    path = new URL(rawUrl, `http://${HOST}`).pathname
  } catch {
    path = rawUrl
  }

  // Drain any request body so the client is not left waiting on a half-sent request.
  req.resume()

  if (method === "GET" && path === "/v1/models") {
    const body = JSON.stringify({ object: "list", data: [{ id: "mock-model", object: "model" }] })
    send(res, 200, body)
    log(method, path, 200)
    return
  }

  send(res, 429, JSON.stringify(ERROR_BODIES[mode]), errorHeaders)
  log(method, path, 429)
})

server.on("error", (error) => {
  console.error(`mock429: server error: ${error.message}`)
  process.exit(1)
})

server.listen(port, HOST, () => {
  const address = server.address()
  const shown = address !== null && typeof address === "object" ? `${address.address}:${address.port}` : `${HOST}:${port}`
  console.log(`mock429: mode=${mode} listening on http://${shown} retry-after=${retryAfter ?? "not set"}`)
})

function shutdown(): void {
  console.log("mock429: stopping")
  server.close(() => process.exit(0))
  server.closeAllConnections()
}

process.on("SIGINT", shutdown)
process.on("SIGTERM", shutdown)
