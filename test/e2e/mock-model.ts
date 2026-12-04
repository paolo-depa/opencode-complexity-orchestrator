/*
 * Fake OpenAI-compatible model for the tool-path end-to-end check.
 *
 * The last user message is expected to be JSON of the form `{ "tool": "...", "args": {...} }`.
 * The mock answers with exactly that single tool call. After a tool result (the last message is
 * then a tool message) it answers with the plain text `ok`, which lets the driver recognise that
 * the turn is over.
 *
 * It implements the two endpoints an `@ai-sdk/openai-compatible` provider needs:
 *  - POST /v1/chat/completions  (streaming SSE and non-streaming JSON)
 *  - GET  /v1/models
 *
 * No real model, no tokens and no network: the server binds 127.0.0.1 only. The driver also
 * records every tool name the host offers, which the end-to-end script can print for context.
 *
 * Exported: startMockModel(port?). Port 0 (the default) picks a free port; the bound port is
 * returned as `port`.
 */
import { createServer } from "node:http"

export interface MockModel {
  /** The port the HTTP server actually bound to (useful when `port` 0 was passed). */
  readonly port: number
  /** Every tool name the host has offered so far, in first-seen order. */
  tools(): string[]
  /** Stops the server. Idempotent. */
  close(): Promise<void>
}

/** Flattens an OpenAI message content value (string or array of parts) to plain text. */
function textOf(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .map((part) => {
      if (typeof part === "string") return part
      if (part && typeof part === "object" && "text" in part) {
        const text = (part as { text?: unknown }).text
        if (typeof text === "string") return text
      }
      return ""
    })
    .join("")
}

export async function startMockModel(port = 0): Promise<MockModel> {
  const offered = new Set<string>()

  const server = createServer((req, res) => {
    let raw = ""
    req.setEncoding("utf8")
    req.on("data", (chunk: string) => {
      raw += chunk
    })
    req.on("end", () => {
      let body: Record<string, unknown> = {}
      try {
        const parsed = JSON.parse(raw || "{}")
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>
      } catch {
        // A malformed body is treated as an empty request, like the throwaway prototype did.
      }

      const tools = Array.isArray(body.tools) ? (body.tools as unknown[]) : []
      for (const tool of tools) {
        if (tool && typeof tool === "object") {
          const fn = (tool as { function?: unknown }).function
          if (fn && typeof fn === "object") {
            const name = (fn as { name?: unknown }).name
            if (typeof name === "string") offered.add(name)
          }
        }
      }

      if ((req.url ?? "").endsWith("/models")) {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ object: "list", data: [{ id: "low" }, { id: "medium" }, { id: "high" }] }))
        return
      }

      const messages = Array.isArray(body.messages) ? (body.messages as unknown[]) : []
      const last = messages[messages.length - 1] as { role?: unknown; content?: unknown } | undefined

      let call: { tool: string; args?: unknown } | undefined
      if (last && last.role === "user") {
        try {
          const parsed = JSON.parse(textOf(last.content).trim()) as { tool?: unknown; args?: unknown } | null
          if (parsed && typeof parsed === "object" && typeof parsed.tool === "string") {
            call = { tool: parsed.tool, args: parsed.args }
          }
        } catch {
          // Not a scripted call; answer "ok".
        }
      }

      const model = typeof body.model === "string" ? body.model : "low"
      const id = "chatcmpl-mock"

      if (!body.stream) {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            id,
            object: "chat.completion",
            created: 0,
            model,
            choices: [
              {
                index: 0,
                finish_reason: call ? "tool_calls" : "stop",
                message: call
                  ? {
                      role: "assistant",
                      content: null,
                      tool_calls: [
                        {
                          id: "call_1",
                          type: "function",
                          function: { name: call.tool, arguments: JSON.stringify(call.args ?? {}) },
                        },
                      ],
                    }
                  : { role: "assistant", content: "ok" },
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        )
        return
      }

      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
      const base = { id, object: "chat.completion.chunk", created: 0, model }
      const send = (chunk: unknown) => res.write(`data: ${JSON.stringify(chunk)}\n\n`)
      if (call) {
        send({
          ...base,
          choices: [
            {
              index: 0,
              delta: {
                role: "assistant",
                content: null,
                tool_calls: [
                  { index: 0, id: "call_1", type: "function", function: { name: call.tool, arguments: "" } },
                ],
              },
              finish_reason: null,
            },
          ],
        })
        send({
          ...base,
          choices: [
            {
              index: 0,
              delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(call.args ?? {}) } }] },
              finish_reason: null,
            },
          ],
        })
        send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })
      } else {
        send({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: null }] })
        send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
      }
      send({ ...base, choices: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })
      res.write("data: [DONE]\n\n")
      res.end()
    })
  })

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening)
      reject(error)
    }
    const onListening = () => {
      server.off("error", onError)
      resolve()
    }
    server.once("error", onError)
    server.once("listening", onListening)
    server.listen(port, "127.0.0.1")
  })

  const address = server.address()
  if (address === null || typeof address === "string") {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    throw new Error("the mock model server did not report a TCP port")
  }

  let closing: Promise<void> | undefined
  const close = (): Promise<void> => {
    if (closing) return closing
    closing = new Promise<void>((resolve, reject) => {
      // Keep-alive sockets from the provider would otherwise hold the close callback open.
      server.closeAllConnections()
      server.close((error) => {
        if (error && (error as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING") reject(error)
        else resolve()
      })
    })
    return closing
  }

  return {
    port: address.port,
    tools: () => [...offered],
    close,
  }
}
