import type { MentorClientRequest, RequestStatus } from './mentor-requests'

export type ModeratorRole = 'moderator' | 'admin'

// 'deleted' is the admin-only tab of deleted profiles (D70). Unlike the other
// three it is not a status group: deletion is the deletedAt timestamp, and a
// deleted profile's status is 'inactive'.
export type MentorModerationFilter = 'pending' | 'approved' | 'declined' | 'deleted'

// 'draft' — returned for edits (moderationNote) or awaiting email confirmation
export type MentorModerationStatus = 'draft' | 'pending' | 'active' | 'inactive' | 'declined'

export interface AdminSession {
  moderatorId: string
  email: string
  name: string
  role: ModeratorRole
  exp: number
  iat: number
}

export interface AdminMentorListItem {
  mentorId: string
  id: number
  name: string
  email: string
  contact: string
  job: string
  workplace: string
  price: string
  status: MentorModerationStatus
  createdAt: string
  /** Set only on rows from the admin-only "Deleted" tab (D70). */
  deletedAt?: string | null
}

export interface AdminMentorDetails {
  mentorId: string
  id: number
  slug: string
  name: string
  email: string
  contact: string
  job: string
  workplace: string
  experience: string
  price: string
  tags: string[]
  about: string
  description: string
  competencies: string
  calendarUrl: string
  status: MentorModerationStatus
  sortOrder: number
  /** Reviewer note written when the profile was returned to draft (cleared on approve). */
  moderationNote?: string
  /** Auto-detected profile picture display style. */
  photoStyle?: string
  /** Set on first approve; once set the mentor can never be returned to draft. */
  activatedAt?: string | null
  /**
   * Set when the profile is deleted (D70). Non-null means every moderation
   * action except Restore is refused, and only an admin can see this payload.
   */
  deletedAt?: string | null
  /** Total mentee requests received (all statuses) — drives the "Requests (N)" button. */
  requestsCount: number
  createdAt: string
  updatedAt: string
}

export interface AdminMentorsListResponse {
  mentors: AdminMentorListItem[]
  total: number
}

export interface AdminMentorResponse {
  mentor: AdminMentorDetails
}

export interface AdminMentorProfileUpdateRequest {
  name: string
  email: string
  contact: string
  job: string
  workplace: string
  experience: string
  price: string
  tags: string[]
  about: string
  description: string
  competencies: string
  calendarUrl: string
}

export interface AdminStatusUpdateRequest {
  status: 'active' | 'inactive'
}

/**
 * Admin override of a mentee request's status. Unlike the mentor-facing flow
 * this accepts ANY status, including moves out of a terminal one.
 */
export interface AdminRequestStatusUpdateRequest {
  status: RequestStatus
  /** The status the admin's page displayed; the write is refused (409) if the row moved. */
  expectedStatus?: RequestStatus
}

/** Status filter on the admin requests list ('all' = no server-side filter). */
export type AdminRequestStatusFilter = 'all' | RequestStatus

/** The mentor a request was sent to; null when the request is orphaned. */
export interface AdminRequestMentor {
  id: string
  name: string
  email: string
  slug: string
}

export type AdminClientRequest = MentorClientRequest & { mentor: AdminRequestMentor | null }

/** One page of the global admin requests list (D92), newest first. */
export interface AdminRequestsPage {
  requests: AdminClientRequest[]
  total: number
  page: number
  pageSize: number
}

/** Filters of the global admin requests list; omitted fields are not sent. */
export interface AdminRequestListQuery {
  page?: number
  pageSize?: number
  status?: RequestStatus
  /** Mentor UUID or legacy id (exact), or email/name substring. */
  mentor?: string
  menteeEmail?: string
}
