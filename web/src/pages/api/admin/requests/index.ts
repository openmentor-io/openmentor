import type { NextApiRequest, NextApiResponse } from 'next'
import { getGoApiClient } from '@/lib/go-api-client'
import { sendUpstreamError } from '@/lib/api-proxy'
import { withObservability } from '@/lib/with-observability'
import type { AdminRequestListQuery, RequestStatus } from '@/types'
import { ALL_REQUEST_STATUSES } from '@/types'

/** The Go API refuses a page above this (keeps the OFFSET far from overflow). */
const MAX_PAGE = 100000

function firstValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

/** Undefined when absent, null when present but not a positive integer. */
function parsePositiveInt(value: string | undefined): number | undefined | null {
  if (value === undefined || value === '') return undefined
  if (!/^\d+$/.test(value)) return null
  const n = Number(value)
  return n >= 1 ? n : null
}

async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed' })
    return
  }

  const cookies = req.headers.cookie
  if (!cookies) {
    res.status(401).json({ error: 'Unauthorized' })
    return
  }

  const page = parsePositiveInt(firstValue(req.query.page))
  const pageSize = parsePositiveInt(firstValue(req.query.pageSize))
  if (page === null || pageSize === null || (page !== undefined && page > MAX_PAGE)) {
    res.status(400).json({ error: 'page and pageSize must be positive integers' })
    return
  }

  const status = firstValue(req.query.status)
  if (status && !ALL_REQUEST_STATUSES.includes(status as RequestStatus)) {
    res.status(400).json({ error: 'Invalid status filter' })
    return
  }

  // Only these parameters reach the Go API; anything else on the URL is dropped.
  const query: AdminRequestListQuery = {}
  if (page !== undefined) query.page = page
  if (pageSize !== undefined) query.pageSize = pageSize
  if (status) query.status = status as RequestStatus
  const mentor = firstValue(req.query.mentor)?.trim()
  if (mentor) query.mentor = mentor
  const menteeEmail = firstValue(req.query.menteeEmail)?.trim()
  if (menteeEmail) query.menteeEmail = menteeEmail

  try {
    const client = getGoApiClient()
    const data = await client.adminListRequests(cookies, query)
    res.status(200).json(data)
  } catch (error) {
    // req.url carries the filter text (emails, names); keep it out of the log.
    sendUpstreamError(res, error, { context: 'admin-list-requests', method: req.method })
  }
}

export default withObservability('/api/admin/requests', handler)
