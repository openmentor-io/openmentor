import type { NextApiRequest, NextApiResponse } from 'next'
import { withObservability } from '@/lib/with-observability'

/**
 * OpenAI app directory domain verification, reached through the
 * /.well-known/openai-apps-challenge rewrite in next.config.js. The verifier
 * always requests the root origin (it strips the MCP path), compares the body
 * byte for byte, and rejects JSON — so the token goes out bare, as text/plain.
 */
async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD')
    res.status(405).end()
    return
  }

  const token = process.env.OPENAI_APPS_CHALLENGE?.trim()
  if (!token) {
    res.status(404).end()
    return
  }

  res.setHeader('Content-Type', 'text/plain; charset=utf-8')
  res.status(200).send(token)
}

export default withObservability('/api/openai-apps-challenge', handler)
