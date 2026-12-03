import type { NextApiRequest, NextApiResponse } from 'next'
import { createMcpHandler } from '@modelcontextprotocol/server'
import constants from '@/config/constants'
import logger from '@/lib/logger'
import { withObservability } from '@/lib/with-observability'
import { createOpenMentorMcpServer } from '@/server/mcp/server'
import { BodyTooLargeError, toWebRequest, writeWebResponse } from '@/server/mcp/http'

/**
 * Public, unauthenticated, read-only MCP endpoint (Claude connectors, ChatGPT
 * apps). Every tool reads the same public catalog the homepage renders; there
 * is deliberately no write tool — a session request goes through the site's
 * form, which carries the captcha and consent the contact flow needs.
 *
 * Serves both protocol eras: 2026-07-28 per-request envelopes and 2025-era
 * initialize-based clients through the SDK's stateless fallback. Stateless,
 * so any container replica can answer any request.
 */

// The SDK reads the raw body itself (it classifies the protocol era from it).
export const config = { api: { bodyParser: false } }

const handler = createMcpHandler(() => createOpenMentorMcpServer(), {
  legacy: 'stateless',
  responseMode: 'json',
  onerror: (error) => {
    logger.warn('MCP request rejected', { error: error.name })
  },
})

const CORS_HEADERS: Record<string, string> = {
  // No cookies or credentials are read here and every response is public
  // catalog data, so a browser-based MCP client (e.g. MCP Inspector) may call it.
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers':
    'Content-Type, Accept, Mcp-Protocol-Version, Mcp-Method, Mcp-Name, Mcp-Session-Id, Last-Event-ID',
  'Access-Control-Expose-Headers': 'Mcp-Protocol-Version, Mcp-Session-Id',
  'Access-Control-Max-Age': '86400',
}

async function mcpRoute(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  for (const [key, value] of Object.entries(CORS_HEADERS)) res.setHeader(key, value)

  if (req.method === 'OPTIONS') {
    res.statusCode = 204
    res.end()
    return
  }

  let request: Request
  try {
    request = await toWebRequest(req, constants.BASE_URL ?? 'https://openmentor.io/')
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      res.statusCode = 413
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ error: 'Request body too large' }))
      return
    }
    throw error
  }

  const response = await handler.fetch(request)
  await writeWebResponse(response, res)
}

export default withObservability('/api/mcp', mcpRoute)
