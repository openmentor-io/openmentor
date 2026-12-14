/**
 * Admin — every mentee request, across all mentors (D92).
 *
 * Filters and the page number live in the URL query, so the mentor edit page
 * can link here with `?mentor=<id>` and back/forward restores a view. Each page
 * is fetched from the server; nothing beyond the current page is kept.
 */

import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/router'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleNotch } from '@fortawesome/free-solid-svg-icons'
import classNames from 'classnames'
import type { AdminRequestStatusFilter, AdminRequestsPage, RequestStatus } from '@/types'
import { ALL_REQUEST_STATUSES, STATUS_LABELS } from '@/types'
import { AuthGateScreen, NoIndexHead } from '@/components'
import { AdminAuthProvider, AdminLayout, useAdminAuth } from '@/components/admin-moderation'
import { StatusBadge, formatDateTime, formatRelativeTime } from '@/components/mentor-admin'
import { ApiError, getAdminRequests } from '@/lib/admin-moderation-api'

const PAGE_SIZE = 25
// The Go API answers 400 above this page.
const MAX_PAGE = 100000

const labelClass = 'mb-1 block text-[13px] font-semibold text-ink'

interface ListFilters {
  mentor: string
  menteeEmail: string
  status: AdminRequestStatusFilter
  page: number
}

function queryString(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? ''
}

function parseFilters(query: Record<string, string | string[] | undefined>): ListFilters {
  const status = queryString(query.status)
  const page = Number(queryString(query.page))
  return {
    mentor: queryString(query.mentor).trim(),
    menteeEmail: queryString(query.menteeEmail).trim(),
    status: ALL_REQUEST_STATUSES.includes(status as RequestStatus)
      ? (status as RequestStatus)
      : 'all',
    page: Number.isInteger(page) && page >= 1 ? Math.min(page, MAX_PAGE) : 1,
  }
}

/** Only non-default values go on the URL, so a plain list stays `/admin/requests`. */
function toUrlQuery(filters: ListFilters): Record<string, string> {
  const query: Record<string, string> = {}
  if (filters.mentor) query.mentor = filters.mentor
  if (filters.menteeEmail) query.menteeEmail = filters.menteeEmail
  if (filters.status !== 'all') query.status = filters.status
  if (filters.page > 1) query.page = String(filters.page)
  return query
}

function AdminRequestsContent(): JSX.Element {
  const router = useRouter()
  const { isAuthenticated, isLoading: authLoading, session } = useAdminAuth()

  const filters = parseFilters(router.query)
  const { mentor, menteeEmail, status, page } = filters

  const [mentorInput, setMentorInput] = useState(mentor)
  const [menteeEmailInput, setMenteeEmailInput] = useState(menteeEmail)
  const [data, setData] = useState<AdminRequestsPage | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // Filters can change faster than responses arrive; only the latest may render.
  const latestFetch = useRef(0)

  useEffect(() => {
    if (!authLoading && !isAuthenticated) {
      router.replace('/admin/login')
      return
    }
    // Requests are admin-only; the backend rejects moderators outright.
    if (!authLoading && session && session.role !== 'admin') {
      router.replace('/admin/mentors/pending')
    }
  }, [authLoading, isAuthenticated, router, session])

  // Keep the inputs in step with the URL (back/forward, a link from the mentor page).
  useEffect(() => {
    setMentorInput(mentor)
    setMenteeEmailInput(menteeEmail)
  }, [mentor, menteeEmail])

  useEffect(() => {
    if (!router.isReady || !isAuthenticated || session?.role !== 'admin') return

    const fetchId = ++latestFetch.current
    setIsLoading(true)
    setError(null)
    getAdminRequests({
      page,
      pageSize: PAGE_SIZE,
      status: status === 'all' ? undefined : status,
      mentor: mentor || undefined,
      menteeEmail: menteeEmail || undefined,
    })
      .then((result) => {
        if (fetchId !== latestFetch.current) return
        // A stale link or a shrunk result set left us past the end.
        const lastPage = Math.max(1, Math.ceil(result.total / result.pageSize))
        if (result.requests.length === 0 && result.total > 0 && page > lastPage) {
          router.replace(
            {
              pathname: router.pathname,
              query: toUrlQuery({ mentor, menteeEmail, status, page: lastPage }),
            },
            undefined,
            { shallow: true },
          )
          return
        }
        setData(result)
      })
      .catch((err: unknown) => {
        if (fetchId !== latestFetch.current) return
        if (err instanceof ApiError && err.status === 401) {
          router.replace('/admin/login')
          return
        }
        setData(null)
        setError(err instanceof Error ? err.message : 'Failed to load requests')
      })
      .finally(() => {
        if (fetchId === latestFetch.current) setIsLoading(false)
      })
  }, [router, router.isReady, isAuthenticated, session, page, status, mentor, menteeEmail])

  const navigate = (next: ListFilters): void => {
    router.push({ pathname: router.pathname, query: toUrlQuery(next) }, undefined, {
      shallow: true,
    })
  }

  const onApply = (e: FormEvent<HTMLFormElement>): void => {
    e.preventDefault()
    navigate({
      ...filters,
      mentor: mentorInput.trim(),
      menteeEmail: menteeEmailInput.trim(),
      page: 1,
    })
  }

  const onClear = (): void => {
    setMentorInput('')
    setMenteeEmailInput('')
    navigate({ mentor: '', menteeEmail: '', status: 'all', page: 1 })
  }

  if (authLoading || !isAuthenticated) {
    return <AuthGateScreen title="Requests" />
  }

  const statusOptions: { value: AdminRequestStatusFilter; label: string }[] = [
    { value: 'all', label: 'All' },
    ...ALL_REQUEST_STATUSES.map((value) => ({ value, label: STATUS_LABELS[value] })),
  ]

  const total = data?.total ?? 0
  const pageSize = data?.pageSize ?? PAGE_SIZE
  const pageCount = Math.max(1, Math.ceil(total / pageSize))
  const requests = data?.requests ?? []
  const firstShown = requests.length > 0 ? (page - 1) * pageSize + 1 : 0
  const lastShown = requests.length > 0 ? firstShown + requests.length - 1 : 0
  const hasFilters = Boolean(mentor || menteeEmail || status !== 'all')

  return (
    <AdminLayout title="Requests">
      <NoIndexHead title="Requests" />

      <form
        onSubmit={onApply}
        className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
      >
        <div>
          <label htmlFor="filter-mentor" className={labelClass}>
            Mentor
          </label>
          <input
            id="filter-mentor"
            type="text"
            value={mentorInput}
            onChange={(e) => setMentorInput(e.target.value)}
            placeholder="ID, email or name"
            maxLength={200}
            className="field"
          />
        </div>
        <div>
          <label htmlFor="filter-mentee-email" className={labelClass}>
            Mentee email
          </label>
          <input
            id="filter-mentee-email"
            type="text"
            value={menteeEmailInput}
            onChange={(e) => setMenteeEmailInput(e.target.value)}
            placeholder="Email or part of it"
            maxLength={200}
            className="field"
          />
        </div>
        <div className="flex gap-2">
          <button type="submit" className="button text-[13px]">
            Apply
          </button>
          <button type="button" onClick={onClear} className="button-ghost text-[13px]">
            Clear
          </button>
        </div>
      </form>

      <div
        className="no-scrollbar mb-4 flex gap-1.5 overflow-x-auto"
        role="group"
        aria-label="Filter by status"
      >
        {statusOptions.map((option) => {
          const isActive = option.value === status
          return (
            <button
              key={option.value}
              type="button"
              onClick={() => navigate({ ...filters, status: option.value, page: 1 })}
              aria-pressed={isActive}
              className={classNames(
                'flex-none rounded-full text-xs font-semibold transition-colors duration-120',
                isActive
                  ? 'bg-brand-navy px-3.5 py-2 text-white'
                  : 'border-[1.5px] border-line bg-white px-[13px] py-[6.5px] text-brand-navy hover:border-brand-cobalt/45',
              )}
            >
              {option.label}
            </button>
          )
        })}
      </div>

      {isLoading && (
        <div className="flex items-center justify-center py-12">
          <FontAwesomeIcon
            icon={faCircleNotch}
            className="animate-spin text-2xl text-brand-cobalt"
          />
        </div>
      )}

      {error && !isLoading && (
        <div className="rounded-card border border-danger/40 bg-white p-4 text-sm font-medium text-danger">
          {error}
        </div>
      )}

      {!isLoading && !error && data && (
        <>
          <div className="meta-mono mb-4 text-ink-mute">
            {total === 0
              ? 'Showing 0 of 0'
              : requests.length === 0
                ? `No requests on this page · ${total} in total`
                : `Showing ${firstShown}–${lastShown} of ${total}`}
          </div>

          {requests.length === 0 && (
            <div className="rounded-card border border-line bg-white p-6 text-sm text-ink-soft">
              {hasFilters ? 'No requests match the current filters.' : 'No requests yet.'}
            </div>
          )}

          {requests.length > 0 && (
            <div className="space-y-2.5">
              {requests.map((request) => (
                <Link
                  key={request.id}
                  href={`/admin/requests/${encodeURIComponent(request.id)}`}
                  className="block rounded-card border border-line bg-white p-4 transition-all duration-180 hover:shadow-card-hover"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="grid min-w-0 flex-1 grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="ph-mask min-w-0">
                        <p className="my-0 font-name text-base font-bold tracking-[-0.015em] text-ink">
                          {request.name}
                        </p>
                        <p className="my-0 break-all text-sm text-ink-soft">{request.email}</p>
                      </div>
                      <div className="min-w-0">
                        <p className="meta-mono my-0 text-ink-mute">Mentor</p>
                        {request.mentor ? (
                          <>
                            <p className="my-0 text-sm font-semibold text-ink">
                              {request.mentor.name}
                            </p>
                            <p className="ph-mask my-0 break-all text-sm text-ink-soft">
                              {request.mentor.email}
                            </p>
                          </>
                        ) : (
                          <p className="my-0 text-sm text-ink-mute">No mentor</p>
                        )}
                      </div>
                    </div>
                    <StatusBadge status={request.status} />
                  </div>
                  <p className="ph-mask my-0 mt-3 line-clamp-2 text-sm text-ink">
                    {request.details}
                  </p>
                  <p className="meta-mono my-0 mt-2 text-ink-mute">
                    {formatDateTime(request.createdAt)} · {formatRelativeTime(request.createdAt)}
                  </p>
                </Link>
              ))}
            </div>
          )}

          {total > 0 && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => navigate({ ...filters, page: page - 1 })}
                disabled={page <= 1}
                className="button-secondary text-[13px]"
              >
                ← Prev
              </button>
              <span className="meta-mono text-ink-mute">
                Page {page} of {pageCount}
              </span>
              <button
                type="button"
                onClick={() => navigate({ ...filters, page: page + 1 })}
                disabled={page >= pageCount}
                className="button-secondary text-[13px]"
              >
                Next →
              </button>
            </div>
          )}
        </>
      )}
    </AdminLayout>
  )
}

export default function AdminRequestsListPage(): JSX.Element {
  return (
    <AdminAuthProvider>
      <AdminRequestsContent />
    </AdminAuthProvider>
  )
}
