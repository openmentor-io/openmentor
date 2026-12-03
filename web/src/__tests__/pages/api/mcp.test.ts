/**
 * @jest-environment node
 */
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import type { NextApiRequest, NextApiResponse } from 'next'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import type { MentorBase, MentorListItem } from '@/types'

jest.mock('@/lib/go-api-client', () => {
  const mockClient = { getAllMentors: jest.fn(), getOneMentorBySlug: jest.fn() }
  return { getGoApiClient: jest.fn(() => mockClient), __mockClient: mockClient }
})

import mcpRoute from '@/pages/api/mcp'
import { resetCatalogCache } from '@/server/mcp/catalog'
import { WIDGET_URI } from '@/server/mcp/widget'

const mockClient = (
  jest.requireMock('@/lib/go-api-client') as {
    __mockClient: { getAllMentors: jest.Mock; getOneMentorBySlug: jest.Mock }
  }
).__mockClient

const baseMentor: MentorBase = {
  id: 1,
  mentorId: '00000000-0000-4000-8000-000000000001',
  slug: 'ada-k8s',
  name: 'Ada',
  job: 'Staff Engineer',
  workplace: 'Example Corp',
  description: '<p>I help with <b>platform</b> work &amp; careers.</p>',
  about: '<p>Ten years of SRE.</p>',
  competencies: 'Kubernetes, Go, Terraform',
  experience: '10+',
  price: '$80',
  tags: ['DevOps/SRE', 'Platform Engineering'],
  menteeCount: 3,
  sessionsCount: 12,
  photo_url: null,
  sortOrder: 1,
  isVisible: true,
  isNew: false,
  calendarType: 'none',
}

// calendarUrl rides along in catalog payloads; the MCP projection must drop it.
const catalog: (MentorListItem & { calendarUrl: string })[] = [
  { ...baseMentor, calendarUrl: 'https://calendly.example/secret-link' },
  {
    ...baseMentor,
    id: 2,
    mentorId: '00000000-0000-4000-8000-000000000002',
    slug: 'bo-design',
    name: 'Bo',
    competencies: 'Figma, UX research',
    tags: ['UX/UI Design'],
    price: 'Free',
    calendarUrl: 'https://calendly.example/other',
  },
]

let server: http.Server
let url: URL

beforeAll(async () => {
  server = http.createServer((req, res) => {
    void mcpRoute(req as NextApiRequest, res as NextApiResponse)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  url = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/mcp`)
})

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

beforeEach(() => {
  resetCatalogCache()
  mockClient.getAllMentors.mockReset().mockResolvedValue(catalog)
  mockClient.getOneMentorBySlug.mockReset()
})

async function connect(mode: 'legacy' | { pin: string }): Promise<Client> {
  const client = new Client({ name: 'jest', version: '1.0.0' }, { versionNegotiation: { mode } })
  await client.connect(new StreamableHTTPClientTransport(url))
  return client
}

type Era = ['2025 initialize clients', 'legacy'] | ['2026-07-28 clients', { pin: string }]
const eras: Era[] = [
  ['2025 initialize clients', 'legacy'],
  ['2026-07-28 clients', { pin: '2026-07-28' }],
]

describe.each(eras)('/api/mcp for %s', (_label, mode) => {
  let client: Client

  beforeEach(async () => {
    client = await connect(mode)
  })

  afterEach(async () => {
    await client.close()
  })

  it('negotiates the era the client asked for', () => {
    if (mode === 'legacy') {
      expect(client.getProtocolEra()).toBe('legacy')
    } else {
      expect(client.getNegotiatedProtocolVersion()).toBe('2026-07-28')
    }
  })

  it('identifies itself with a website and icons for directory listings', () => {
    const info = client.getServerVersion()
    expect(info).toMatchObject({ name: 'openmentor', websiteUrl: 'http://localhost:3000/' })
    expect(info?.icons?.map((i) => i.sizes?.[0])).toEqual(['64x64', '512x512'])
  })

  it('lists three read-only tools, annotated as both directories require', async () => {
    const { tools } = await client.listTools()
    expect(tools.map((t) => t.name).sort()).toEqual([
      'get_mentor_profile',
      'list_mentor_topics',
      'search_mentors',
    ])
    for (const tool of tools) {
      expect(tool.title).toBeTruthy()
      expect(tool.annotations).toMatchObject({
        title: expect.any(String),
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      })
    }
    const search = tools.find((t) => t.name === 'search_mentors')
    expect(search?._meta).toMatchObject({ ui: { resourceUri: WIDGET_URI } })
  })

  it('searches the catalog and returns public cards only', async () => {
    const result = await client.callTool({
      name: 'search_mentors',
      arguments: { query: 'kubernetes', max_price_usd: 100 },
    })
    expect(result.isError).toBeFalsy()
    const structured = result.structuredContent as {
      mentors: Record<string, unknown>[]
      total: number
    }
    expect(structured.total).toBe(1)
    expect(structured.mentors[0]).toMatchObject({
      slug: 'ada-k8s',
      price: '$80',
      profile_url: 'http://localhost:3000/mentor/ada-k8s',
      request_url: 'http://localhost:3000/mentor/ada-k8s/contact',
    })
    const serialized = JSON.stringify(result)
    expect(serialized).not.toContain('calendly.example')
    expect(serialized).not.toContain('00000000-0000-4000-8000-000000000001"')
    expect(JSON.stringify(result.content)).toContain('/mentor/ada-k8s/contact')
  })

  it('rejects arguments outside the schema', async () => {
    const result = await client.callTool({ name: 'search_mentors', arguments: { limit: 500 } })
    expect(result.isError).toBe(true)
  })

  it('returns a profile as plain text, with HTML stripped', async () => {
    mockClient.getOneMentorBySlug.mockResolvedValue(catalog[0])
    const result = await client.callTool({
      name: 'get_mentor_profile',
      arguments: { slug: 'ada-k8s' },
    })
    const { mentor } = result.structuredContent as { mentor: Record<string, unknown> }
    expect(mentor.description).toBe('I help with platform work & careers.')
    expect(mentor.accepting_requests).toBe(true)
    expect(JSON.stringify(result)).not.toContain('calendly.example')
  })

  it('explains a missing mentor instead of failing generically', async () => {
    mockClient.getOneMentorBySlug.mockResolvedValue(null)
    const result = await client.callTool({
      name: 'get_mentor_profile',
      arguments: { slug: 'nobody' },
    })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('search_mentors')
  })

  it('reports an upstream outage as a retryable tool error', async () => {
    mockClient.getAllMentors.mockRejectedValue(new Error('Go API error: 502'))
    const result = await client.callTool({ name: 'search_mentors', arguments: {} })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('try the same call again')
  })

  it('serves the card UI as an MCP Apps resource', async () => {
    const { contents } = await client.readResource({ uri: WIDGET_URI })
    expect(contents[0].mimeType).toBe('text/html;profile=mcp-app')
    const html = (contents[0] as { text: string }).text
    expect(html).toContain('ui/initialize')
    expect(html).toContain('ui/open-link')
    expect(html).not.toContain('innerHTML')
    expect(contents[0]._meta).toMatchObject({ 'openai/widgetDomain': 'http://localhost:3000' })
  })
})

describe('/api/mcp HTTP edges', () => {
  it('answers a CORS preflight', async () => {
    const res = await fetch(url, { method: 'OPTIONS' })
    expect(res.status).toBe(204)
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
  })

  it('refuses an oversized body before parsing it', async () => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', pad: 'x'.repeat(70 * 1024) }),
    })
    expect(res.status).toBe(413)
  })

  it('caches the catalog across calls', async () => {
    const client = await connect('legacy')
    await client.callTool({ name: 'search_mentors', arguments: {} })
    await client.callTool({ name: 'search_mentors', arguments: { query: 'figma' } })
    await client.close()
    expect(mockClient.getAllMentors).toHaveBeenCalledTimes(1)
  })
})
