import { createMocks } from 'node-mocks-http'
import handler from '@/pages/api/openai-apps-challenge'

jest.mock('@/lib/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  logError: jest.fn(),
  logHttpRequest: jest.fn(),
}))

// eslint-disable-next-line @typescript-eslint/no-require-imports
const nextConfig = require('../../../../next.config.js') as {
  rewrites: () => Promise<{ source: string; destination: string }[]>
}

describe('api/openai-apps-challenge', () => {
  const original = process.env.OPENAI_APPS_CHALLENGE

  afterEach(() => {
    process.env.OPENAI_APPS_CHALLENGE = original
  })

  it('serves the token as bare text/plain', async () => {
    process.env.OPENAI_APPS_CHALLENGE = ' tok_abc123 \n'
    const { req, res } = createMocks({ method: 'GET' })
    await handler(req, res)
    expect(res.statusCode).toBe(200)
    expect(res._getHeaders()['content-type']).toBe('text/plain; charset=utf-8')
    expect(res._getData()).toBe('tok_abc123')
  })

  it('is 404 until a token is configured', async () => {
    delete process.env.OPENAI_APPS_CHALLENGE
    const { req, res } = createMocks({ method: 'GET' })
    await handler(req, res)
    expect(res.statusCode).toBe(404)
  })

  it('refuses other methods', async () => {
    process.env.OPENAI_APPS_CHALLENGE = 'tok'
    const { req, res } = createMocks({ method: 'POST' })
    await handler(req, res)
    expect(res.statusCode).toBe(405)
  })

  it('is reachable at the well-known path the verifier requests', async () => {
    const rewrites = await nextConfig.rewrites()
    expect(rewrites).toContainEqual({
      source: '/.well-known/openai-apps-challenge',
      destination: '/api/openai-apps-challenge',
    })
  })
})
