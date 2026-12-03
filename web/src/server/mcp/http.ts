import type { IncomingMessage, ServerResponse } from 'node:http'

/** MCP JSON-RPC bodies here are a few hundred bytes; anything near this is not a client. */
export const MAX_MCP_BODY_BYTES = 64 * 1024

export class BodyTooLargeError extends Error {
  constructor() {
    super('MCP request body too large')
    this.name = 'BodyTooLargeError'
  }
}

export async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer)
    size += buf.length
    if (size > limit) throw new BodyTooLargeError()
    chunks.push(buf)
  }
  return Buffer.concat(chunks)
}

/**
 * Node request -> web Request, for the SDK's fetch-shaped handler. The URL is
 * built on the configured origin, not the Host header: nothing in the SDK
 * should see a client-chosen host.
 */
export async function toWebRequest(req: IncomingMessage, origin: string): Promise<Request> {
  const headers = new Headers()
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue
    if (Array.isArray(value)) value.forEach((v) => headers.append(key, v))
    else headers.set(key, value)
  }
  const method = req.method ?? 'GET'
  const hasBody = method !== 'GET' && method !== 'HEAD'
  const body = hasBody ? await readBody(req, MAX_MCP_BODY_BYTES) : undefined
  return new Request(new URL(req.url ?? '/', origin), {
    method,
    headers,
    body: body ? new Uint8Array(body) : undefined,
  })
}

/** Web Response -> Node response, streaming so an SSE answer is not buffered. */
export async function writeWebResponse(response: Response, res: ServerResponse): Promise<void> {
  res.statusCode = response.status
  response.headers.forEach((value, key) => {
    res.setHeader(key, value)
  })
  if (!response.body) {
    res.end()
    return
  }
  const reader = response.body.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      res.write(value)
    }
  } finally {
    res.end()
  }
}
