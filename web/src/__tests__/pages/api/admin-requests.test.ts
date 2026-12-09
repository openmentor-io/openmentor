import { createMocks } from 'node-mocks-http'
import type { NextApiRequest, NextApiResponse } from 'next'

jest.mock('@/lib/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  logError: jest.fn(),
  logHttpRequest: jest.fn(),
}))

const mockAdminListRequests = jest.fn()
const mockAdminGetRequest = jest.fn()
const mockAdminUpdateRequestStatus = jest.fn()

jest.mock('@/lib/go-api-client', () => {
  class HttpError extends Error {
    statusCode: number
    statusText: string
    body: string

    constructor(statusCode: number, statusText: string, body: string) {
      super(`Go API error: ${statusCode} ${statusText} - ${body}`)
      this.name = 'HttpError'
      this.statusCode = statusCode
      this.statusText = statusText
      this.body = body
    }
  }

  return {
    HttpError,
    getGoApiClient: () => ({
      adminListRequests: mockAdminListRequests,
      adminGetRequest: mockAdminGetRequest,
      adminUpdateRequestStatus: mockAdminUpdateRequestStatus,
    }),
  }
})

import listHandler from '@/pages/api/admin/requests/index'
import getHandler from '@/pages/api/admin/requests/[id]/index'
import statusHandler from '@/pages/api/admin/requests/[id]/status'
import { HttpError } from '@/lib/go-api-client'

const COOKIE = 'admin_session=token'

type Handler = (req: NextApiRequest, res: NextApiResponse) => Promise<void> | void

async function call(
  handler: Handler,
  options: Parameters<typeof createMocks<NextApiRequest, NextApiResponse>>[0],
): Promise<ReturnType<typeof createMocks<NextApiRequest, NextApiResponse>>['res']> {
  const { req, res } = createMocks<NextApiRequest, NextApiResponse>(options)
  await handler(req, res)
  return res
}

beforeEach(() => {
  jest.clearAllMocks()
})

describe('api/admin/requests', () => {
  it('returns 405 for non-GET requests', async () => {
    const res = await call(listHandler, { method: 'POST', headers: { cookie: COOKIE } })
    expect(res.statusCode).toBe(405)
    expect(mockAdminListRequests).not.toHaveBeenCalled()
  })

  it('returns 401 when no admin session cookie is present', async () => {
    const res = await call(listHandler, { method: 'GET' })
    expect(res.statusCode).toBe(401)
    expect(mockAdminListRequests).not.toHaveBeenCalled()
  })

  it('forwards only the whitelisted parameters, trimmed', async () => {
    const page = { requests: [], total: 0, page: 2, pageSize: 25 }
    mockAdminListRequests.mockResolvedValue(page)

    const res = await call(listHandler, {
      method: 'GET',
      headers: { cookie: COOKIE },
      query: {
        page: '2',
        pageSize: '25',
        status: 'reschedule',
        mentor: '  Jane  ',
        menteeEmail: ' a@example.com ',
        sort: 'oldest',
        internal: 'x',
      },
    })

    expect(res.statusCode).toBe(200)
    expect(res._getJSONData()).toEqual(page)
    expect(mockAdminListRequests).toHaveBeenCalledWith(COOKIE, {
      page: 2,
      pageSize: 25,
      status: 'reschedule',
      mentor: 'Jane',
      menteeEmail: 'a@example.com',
    })
  })

  it('omits empty filters', async () => {
    mockAdminListRequests.mockResolvedValue({ requests: [], total: 0, page: 1, pageSize: 25 })

    const res = await call(listHandler, {
      method: 'GET',
      headers: { cookie: COOKIE },
      query: { mentor: '   ', menteeEmail: '', status: '' },
    })

    expect(res.statusCode).toBe(200)
    expect(mockAdminListRequests).toHaveBeenCalledWith(COOKIE, {})
  })

  it.each([
    ['status', 'archived'],
    ['page', '0'],
    ['page', 'abc'],
    ['page', '-1'],
    ['pageSize', '1.5'],
    ['page', '100001'],
  ])('returns 400 for invalid %s=%p', async (key, value) => {
    const res = await call(listHandler, {
      method: 'GET',
      headers: { cookie: COOKIE },
      query: { [key]: value },
    })
    expect(res.statusCode).toBe(400)
    expect(mockAdminListRequests).not.toHaveBeenCalled()
  })

  it('propagates the Go API error status and body (moderator role rejected)', async () => {
    mockAdminListRequests.mockRejectedValue(
      new HttpError(403, 'Forbidden', JSON.stringify({ error: 'Access denied' })),
    )

    const res = await call(listHandler, { method: 'GET', headers: { cookie: COOKIE } })

    expect(res.statusCode).toBe(403)
    expect(res._getJSONData()).toEqual({ error: 'Access denied' })
  })

  it('hides a 5xx body behind a generic 500', async () => {
    mockAdminListRequests.mockRejectedValue(new HttpError(500, 'Internal', 'pq: secret detail'))

    const res = await call(listHandler, { method: 'GET', headers: { cookie: COOKIE } })

    expect(res.statusCode).toBe(500)
    expect(res._getJSONData()).toEqual({ error: 'Internal server error' })
  })
})

describe('api/admin/requests/[id]', () => {
  const query = { id: 'req-1' }

  it('returns 405 for non-GET requests', async () => {
    const res = await call(getHandler, { method: 'POST', headers: { cookie: COOKIE }, query })
    expect(res.statusCode).toBe(405)
    expect(mockAdminGetRequest).not.toHaveBeenCalled()
  })

  it('returns 401 when no admin session cookie is present', async () => {
    const res = await call(getHandler, { method: 'GET', query })
    expect(res.statusCode).toBe(401)
    expect(mockAdminGetRequest).not.toHaveBeenCalled()
  })

  it('returns the request', async () => {
    const request = { id: 'req-1', status: 'pending', mentor: null }
    mockAdminGetRequest.mockResolvedValue(request)

    const res = await call(getHandler, { method: 'GET', headers: { cookie: COOKIE }, query })

    expect(mockAdminGetRequest).toHaveBeenCalledWith(COOKIE, 'req-1')
    expect(res.statusCode).toBe(200)
    expect(res._getJSONData()).toEqual({ request })
  })

  it('returns 404 when the Go API does not know the request', async () => {
    mockAdminGetRequest.mockResolvedValue(null)

    const res = await call(getHandler, { method: 'GET', headers: { cookie: COOKIE }, query })

    expect(res.statusCode).toBe(404)
  })

  it('propagates the Go API error status and body', async () => {
    mockAdminGetRequest.mockRejectedValue(
      new HttpError(403, 'Forbidden', JSON.stringify({ error: 'Access denied' })),
    )

    const res = await call(getHandler, { method: 'GET', headers: { cookie: COOKIE }, query })

    expect(res.statusCode).toBe(403)
    expect(res._getJSONData()).toEqual({ error: 'Access denied' })
  })
})

describe('api/admin/requests/[id]/status', () => {
  const query = { id: 'req-1' }

  it('returns 405 for non-POST requests', async () => {
    const res = await call(statusHandler, { method: 'GET', headers: { cookie: COOKIE }, query })
    expect(res.statusCode).toBe(405)
    expect(mockAdminUpdateRequestStatus).not.toHaveBeenCalled()
  })

  it('returns 401 when no admin session cookie is present', async () => {
    const res = await call(statusHandler, { method: 'POST', query, body: { status: 'done' } })
    expect(res.statusCode).toBe(401)
    expect(mockAdminUpdateRequestStatus).not.toHaveBeenCalled()
  })

  it.each(['archived', '', undefined, null])(
    'returns 400 for invalid status %p',
    async (status) => {
      const res = await call(statusHandler, {
        method: 'POST',
        headers: { cookie: COOKIE },
        query,
        body: { status },
      })
      expect(res.statusCode).toBe(400)
      expect(mockAdminUpdateRequestStatus).not.toHaveBeenCalled()
    },
  )

  // The admin override accepts every status, terminal ones included — that is
  // the difference from the mentor-facing endpoint.
  it.each([
    'pending',
    'contacted',
    'working',
    'done',
    'reschedule',
    'declined',
    'unavailable',
  ] as const)('forwards %s to the Go API with the admin session cookie', async (status) => {
    const updated = { id: 'req-1', status, mentor: null }
    mockAdminUpdateRequestStatus.mockResolvedValue(updated)

    const res = await call(statusHandler, {
      method: 'POST',
      headers: { cookie: COOKIE },
      query,
      body: { status },
    })

    expect(mockAdminUpdateRequestStatus).toHaveBeenCalledWith(COOKIE, 'req-1', status)
    expect(res.statusCode).toBe(200)
    expect(res._getJSONData()).toEqual({ request: updated })
  })

  it('forwards the status the admin saw so a stale view is refused', async () => {
    mockAdminUpdateRequestStatus.mockResolvedValue({ id: 'req-1', status: 'pending', mentor: null })

    const res = await call(statusHandler, {
      method: 'POST',
      headers: { cookie: COOKIE },
      query,
      body: { status: 'pending', expectedStatus: 'done' },
    })

    expect(res.statusCode).toBe(200)
    expect(mockAdminUpdateRequestStatus).toHaveBeenCalledWith(COOKIE, 'req-1', 'pending', 'done')
  })

  it('drops an unknown expectedStatus instead of forwarding it', async () => {
    mockAdminUpdateRequestStatus.mockResolvedValue({ id: 'req-1', status: 'pending', mentor: null })

    await call(statusHandler, {
      method: 'POST',
      headers: { cookie: COOKIE },
      query,
      body: { status: 'pending', expectedStatus: 'archived' },
    })

    expect(mockAdminUpdateRequestStatus).toHaveBeenCalledWith(COOKIE, 'req-1', 'pending')
  })

  it('propagates a lost compare-and-set as 409', async () => {
    mockAdminUpdateRequestStatus.mockRejectedValue(
      new HttpError(409, 'Conflict', JSON.stringify({ error: 'Request was modified' })),
    )

    const res = await call(statusHandler, {
      method: 'POST',
      headers: { cookie: COOKIE },
      query,
      body: { status: 'working' },
    })

    expect(res.statusCode).toBe(409)
    expect(res._getJSONData()).toEqual({ error: 'Request was modified' })
  })
})
