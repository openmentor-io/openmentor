/**
 * Admin — single mentee request.
 *
 * Read-only view of what the mentee sent plus the admin status override. The
 * override is deliberately unrestricted: unlike the mentor's own inbox it can
 * move a request BACK out of a terminal status ("done" / "declined" /
 * "unavailable"), which is the reason this page exists. It never emails the
 * mentee — the backend keeps admin edits silent.
 */

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/router'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleNotch, faStar } from '@fortawesome/free-solid-svg-icons'
import type { AdminClientRequest, RequestStatus } from '@/types'
import { STATUS_LABELS } from '@/types'
import { AuthGateScreen, NoIndexHead } from '@/components'
import { AdminAuthProvider, AdminLayout, useAdminAuth } from '@/components/admin-moderation'
import {
  MetaItem,
  StatusBadge,
  formatDateTime,
  formatRelativeTime,
} from '@/components/mentor-admin'
import { ApiError, getAdminRequest, updateAdminRequestStatus } from '@/lib/admin-moderation-api'

const STATUS_GROUPS: { label: string; statuses: RequestStatus[] }[] = [
  { label: 'Active', statuses: ['pending', 'contacted', 'working', 'reschedule'] },
  { label: 'Closed', statuses: ['done', 'declined', 'unavailable'] },
]

const linkClass =
  'text-sm font-semibold text-brand-cobalt transition-colors duration-120 hover:text-brand-navy'

const sectionTitleClass =
  'mb-2.5 font-display text-[13px] font-extrabold uppercase tracking-[0.03em] text-ink'

/** statusChangedAt is NULL on rows that predate status tracking. */
function formatOptionalDateTime(value: string | null): string {
  return value ? formatDateTime(value) : '—'
}

function AdminRequestDetailsContent(): JSX.Element {
  const router = useRouter()
  const { requestId } = router.query
  const clientRequestId = Array.isArray(requestId) ? requestId[0] : requestId
  const { isAuthenticated, isLoading: authLoading, session } = useAdminAuth()

  const [request, setRequest] = useState<AdminClientRequest | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [savingStatus, setSavingStatus] = useState<RequestStatus | null>(null)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [savedStatus, setSavedStatus] = useState<RequestStatus | null>(null)

  useEffect(() => {
    if (!authLoading && !isAuthenticated) {
      router.replace('/admin/login')
      return
    }
    if (!authLoading && session && session.role !== 'admin') {
      router.replace('/admin/mentors/pending')
    }
  }, [authLoading, isAuthenticated, router, session])

  useEffect(() => {
    if (!isAuthenticated || session?.role !== 'admin' || !clientRequestId) return

    let mounted = true
    const load = async (): Promise<void> => {
      try {
        setIsLoading(true)
        setError(null)
        const requestData = await getAdminRequest(clientRequestId)
        if (!mounted) return
        if (!requestData) {
          setError('Request not found')
          return
        }
        setRequest(requestData)
      } catch (err) {
        if (!mounted) return
        if (err instanceof ApiError && err.status === 401) {
          router.replace('/admin/login')
          return
        }
        setError(err instanceof Error ? err.message : 'Failed to load the request')
      } finally {
        if (mounted) setIsLoading(false)
      }
    }

    load()
    return () => {
      mounted = false
    }
  }, [isAuthenticated, session, clientRequestId, router])

  // The status moved after this page loaded: show the fresh one next to the
  // message rather than asking for a reload.
  const showConflict = async (id: string): Promise<void> => {
    let fresh: AdminClientRequest | null = null
    try {
      fresh = await getAdminRequest(id)
    } catch {
      // Fall through to the generic message below.
    }
    if (fresh) {
      setRequest(fresh)
      setStatusError(
        `Someone else changed this request in the meantime — it is now "${STATUS_LABELS[fresh.status]}". Nothing was overwritten; pick a status again if it still needs changing.`,
      )
    } else {
      setStatusError(
        'This request was changed by someone else in the meantime. Reload the page to see its current status.',
      )
    }
  }

  const onSetStatus = async (status: RequestStatus): Promise<void> => {
    if (!request || savingStatus || status === request.status) return

    setSavingStatus(status)
    setStatusError(null)
    setSavedStatus(null)
    try {
      const updated = await updateAdminRequestStatus(request.id, status, request.status)
      setRequest(updated)
      setSavedStatus(updated.status)
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        router.replace('/admin/login')
      } else if (err instanceof ApiError && err.status === 409) {
        await showConflict(request.id)
      } else {
        setStatusError(err instanceof Error ? err.message : 'Failed to update the status')
      }
    } finally {
      setSavingStatus(null)
    }
  }

  if (authLoading || !isAuthenticated) {
    return <AuthGateScreen title="Request" />
  }

  return (
    <AdminLayout title="Request">
      <NoIndexHead title="Request" />

      <div className="mb-4 flex flex-wrap items-center gap-4">
        <Link href="/admin/requests" className={linkClass}>
          ← All requests
        </Link>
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

      {!isLoading && !error && request && (
        <div className="max-w-[820px] space-y-3.5">
          {/* Header */}
          <div className="rounded-panel border border-line bg-white p-5 sm:px-7 sm:py-6">
            <div className="flex flex-wrap items-baseline gap-3">
              <h2 className="ph-mask my-0 font-name text-xl font-bold normal-case tracking-[-0.015em] text-ink">
                {request.name}
              </h2>
              <StatusBadge status={request.status} />
            </div>
            <div className="mt-1 text-sm text-ink-soft">
              <a
                href={`mailto:${request.email}`}
                className="ph-mask break-all text-brand-cobalt transition-colors duration-120 hover:text-brand-navy"
              >
                {request.email}
              </a>{' '}
              · requested {formatRelativeTime(request.createdAt)}
            </div>
          </div>

          {/* Mentor */}
          <div className="rounded-panel border border-line bg-white p-5 sm:px-7 sm:py-6">
            <div className={sectionTitleClass}>Mentor</div>
            {request.mentor ? (
              <>
                <p className="my-0 font-name text-base font-bold tracking-[-0.015em] text-ink">
                  {request.mentor.name}
                </p>
                <p className="ph-mask my-0 break-all text-sm text-ink-soft">
                  {request.mentor.email}
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-4">
                  <Link
                    href={`/admin/mentors/${encodeURIComponent(request.mentor.id)}`}
                    className={linkClass}
                  >
                    Mentor profile
                  </Link>
                  <Link
                    href={{ pathname: '/admin/requests', query: { mentor: request.mentor.id } }}
                    className={linkClass}
                  >
                    All requests of this mentor
                  </Link>
                </div>
              </>
            ) : (
              <p className="my-0 text-sm text-ink-soft">
                This request is not linked to a mentor any more.
              </p>
            )}
          </div>

          {/* Message */}
          <div className="rounded-panel border border-line bg-white p-5 sm:px-7 sm:py-6">
            <div className={sectionTitleClass}>Their message</div>
            <p className="ph-mask my-0 whitespace-pre-wrap text-[14.5px] leading-relaxed text-ink">
              {request.details}
            </p>
            <div className="ph-mask mt-4 grid grid-cols-2 gap-4 border-t border-line pt-4 sm:grid-cols-4 sm:gap-6">
              <MetaItem label="Level" value={request.level || '—'} />
              <MetaItem
                label="Email"
                value={request.email}
                href={`mailto:${request.email}`}
                copyable
              />
              {request.contact ? (
                <MetaItem label="Contact" value={request.contact} copyable />
              ) : (
                <MetaItem label="Contact" value="—" />
              )}
              <MetaItem label="Received" value={formatDateTime(request.createdAt)} />
            </div>
          </div>

          {/* Review, when the mentee left one */}
          {request.review && (
            <div className="rounded-panel border border-line bg-white p-5 sm:px-7 sm:py-6">
              <div className={`${sectionTitleClass} flex items-center gap-2`}>
                <FontAwesomeIcon icon={faStar} className="text-brand-mint" />
                Review
              </div>
              <p className="ph-mask my-0 whitespace-pre-wrap text-[14.5px] leading-relaxed text-ink">
                {request.review}
              </p>
            </div>
          )}

          {/* Decline details, when the mentor declined */}
          {(request.declineReason || request.declineComment) && (
            <div className="rounded-panel border border-line bg-white p-5 sm:px-7 sm:py-6">
              <div className={sectionTitleClass}>Decline details</div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <MetaItem label="Reason" value={request.declineReason || '—'} />
              </div>
              {request.declineComment && (
                <p className="ph-mask my-0 mt-3 whitespace-pre-wrap text-[14.5px] leading-relaxed text-ink">
                  {request.declineComment}
                </p>
              )}
            </div>
          )}

          {/* Status + admin override */}
          <div className="rounded-panel border border-line bg-white p-5 sm:px-7 sm:py-6">
            <div className={sectionTitleClass}>Status</div>
            <div className="mb-4 grid grid-cols-2 gap-4 sm:grid-cols-4 sm:gap-6">
              <MetaItem label="Current status" value={STATUS_LABELS[request.status]} />
              <MetaItem
                label="Status changed"
                value={formatOptionalDateTime(request.statusChangedAt)}
              />
              {request.scheduledAt && (
                <MetaItem label="Scheduled" value={formatDateTime(request.scheduledAt)} />
              )}
              <MetaItem label="Last modified" value={formatDateTime(request.modifiedAt)} />
            </div>

            <div className="border-t border-line pt-4">
              <p className="my-0 mb-1 text-[13px] font-semibold text-ink">Set status</p>
              <p className="my-0 mb-3 text-[13px] text-ink-soft">
                Any status may be set, including moving a closed request back into the mentor&apos;s
                active list. It applies immediately. No email is sent to the mentee.
              </p>

              <div className="space-y-3">
                {STATUS_GROUPS.map((group) => (
                  <div key={group.label}>
                    <p className="meta-mono my-0 mb-1.5 text-ink-mute">{group.label}</p>
                    <div className="flex flex-wrap gap-2" role="group" aria-label={group.label}>
                      {group.statuses.map((status) => {
                        const isCurrent = status === request.status
                        const isSaving = savingStatus === status
                        return (
                          <button
                            key={status}
                            type="button"
                            onClick={() => onSetStatus(status)}
                            // The current status is not `disabled`: that would render it
                            // greyed out, as if unavailable, instead of as the active one.
                            disabled={!isCurrent && savingStatus !== null}
                            aria-disabled={isCurrent}
                            aria-pressed={isCurrent}
                            className={`${isCurrent ? 'button pointer-events-none' : 'button-secondary'} text-[13px]`}
                          >
                            {isSaving && (
                              <FontAwesomeIcon icon={faCircleNotch} className="mr-2 animate-spin" />
                            )}
                            {STATUS_LABELS[status]}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                ))}
              </div>

              {statusError && (
                <p className="my-0 mt-3 text-sm font-medium text-danger" role="alert">
                  {statusError}
                </p>
              )}
              {savedStatus && !statusError && (
                <p className="my-0 mt-3 text-sm font-medium text-mint-ink" role="status">
                  Status set to &quot;{STATUS_LABELS[savedStatus]}&quot;.
                </p>
              )}
            </div>
          </div>

          <div className="meta-mono text-ink-mute">Request ID: {request.id}</div>
        </div>
      )}
    </AdminLayout>
  )
}

export default function AdminRequestDetailsPage(): JSX.Element {
  return (
    <AdminAuthProvider>
      <AdminRequestDetailsContent />
    </AdminAuthProvider>
  )
}
