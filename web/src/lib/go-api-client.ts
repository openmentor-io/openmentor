/**
 * HTTP client for Go API backend
 * Handles authentication, retries, error handling for calls to the Go API
 */

import { context, propagation } from '@opentelemetry/api'
import { redactUrl } from '@/lib/redact'
import type {
  MentorBase,
  MentorWithSecureFields,
  MentorListItem,
  AdminSession,
  AdminMentorDetails,
  AdminMentorsListResponse,
  AdminMentorResponse,
  AdminMentorProfileUpdateRequest,
  AdminStatusUpdateRequest,
  MentorModerationFilter,
  GetAllMentorsParams,
  GetOneMentorParams,
  ContactMentorRequest,
  ContactMentorResponse,
  ScheduleMigrationRequest,
  ScheduleMigrationResponse,
  ConfirmMentorEmailRequest,
  ConfirmMentorEmailResponse,
  SaveProfileRequest,
  SaveProfileResponse,
  UploadProfilePictureRequest,
  UploadProfilePictureResponse,
  UpdateProfileStatusRequest,
  UpdateProfileStatusResponse,
  SubmitProfileResponse,
  AdminMentorReturnRequest,
  AdminMentorDeleteRequest,
  DeleteProfileRequest,
  DeleteProfileResponse,
  RegisterMentorRequest,
  RegisterMentorResponse,
  MentorClientRequest,
  MentorSession,
  MenteeSession,
  MenteeRequestsResponse,
  MenteeSubmitReviewPayload,
  RequestStatus,
  DeclineRequestPayload,
  RequestsListResponse,
  UsernameAvailabilityResult,
  UsernameStatusResponse,
  ChangeUsernameResponse,
  AdminClientRequest,
  AdminRequestListQuery,
  AdminRequestsPage,
} from '@/types'

// HTTP client configuration
const HTTP_CONFIG = {
  TIMEOUT_MS: 30000, // 30 seconds
} as const

/**
 * Custom error class for HTTP errors with status code
 */
export class HttpError extends Error {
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

interface RequestOptions {
  headers?: Record<string, string>
  body?: Record<string, unknown>
}

type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE'

class GoApiClient {
  private baseURL: string
  private internalToken: string
  private timeout: number

  constructor(baseURL: string, internalToken: string) {
    this.baseURL = baseURL
    this.internalToken = internalToken
    this.timeout = HTTP_CONFIG.TIMEOUT_MS
  }

  /**
   * Make an HTTP request to the Go API
   */
  async request<T>(method: HttpMethod, path: string, options: RequestOptions = {}): Promise<T> {
    const url = `${this.baseURL}${path}`
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-internal-mentors-api-auth-token': this.internalToken,
      ...options.headers,
    }

    // Inject W3C Trace Context headers for distributed tracing
    propagation.inject(context.active(), headers)

    try {
      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), this.timeout)

      const response = await fetch(url, {
        method,
        headers,
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      })

      clearTimeout(timeoutId)

      if (!response.ok) {
        const errorText = await response.text()
        throw new HttpError(response.status, response.statusText, errorText)
      }

      return (await response.json()) as T
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new Error(`Go API request timeout after ${this.timeout}ms: ${redactUrl(path)}`)
      }
      throw error
    }
  }

  /**
   * Get all mentors
   */
  async getAllMentors(params: GetAllMentorsParams = {}): Promise<MentorListItem[]> {
    return this.request<MentorListItem[]>('POST', '/api/v1/internal/mentors', {
      body: {
        only_visible: params.onlyVisible,
        drop_long_fields: params.drop_long_fields,
      },
    })
  }

  /**
   * Get a single mentor by slug
   */
  async getOneMentorBySlug(
    slug: string,
    params: GetOneMentorParams = {}
  ): Promise<MentorBase | MentorWithSecureFields | null> {
    try {
      return await this.request<MentorBase | MentorWithSecureFields>(
        'POST',
        `/api/v1/internal/mentors?slug=${encodeURIComponent(slug)}`,
        {
          body: {
            show_hidden: params.showHiddenFields,
          },
        }
      )
    } catch (error) {
      // Return null for 404 (mentor not found) - this is expected behavior
      if (error instanceof HttpError && error.statusCode === 404) {
        return null
      }
      // Re-throw other errors
      throw error
    }
  }

  /**
   * Get a single mentor by ID
   */
  async getOneMentorById(
    id: number,
    params: GetOneMentorParams = {}
  ): Promise<MentorBase | MentorWithSecureFields | null> {
    try {
      return await this.request<MentorBase | MentorWithSecureFields>(
        'POST',
        `/api/v1/internal/mentors?id=${id}`,
        {
          body: {
            show_hidden: params.showHiddenFields,
          },
        }
      )
    } catch (error) {
      // Return null for 404 (mentor not found) - this is expected behavior
      if (error instanceof HttpError && error.statusCode === 404) {
        return null
      }
      // Re-throw other errors
      throw error
    }
  }

  /**
   * Get a single mentor by UUID
   */
  async getOneMentorByUuid(
    uuid: string,
    params: GetOneMentorParams = {}
  ): Promise<MentorBase | MentorWithSecureFields> {
    return this.request<MentorBase | MentorWithSecureFields>(
      'POST',
      `/api/v1/internal/mentors?rec=${encodeURIComponent(uuid)}`,
      {
        body: {
          show_hidden: params.showHiddenFields,
        },
      }
    )
  }

  /**
   * Contact a mentor
   */
  async contactMentor(contactData: ContactMentorRequest): Promise<ContactMentorResponse> {
    return this.request<ContactMentorResponse>('POST', '/api/v1/contact-mentor', {
      body: contactData as unknown as Record<string, unknown>,
    })
  }

  /**
   * Schedule a getmentor.dev profile migration (public /migrate page, D22)
   */
  async scheduleMigration(data: ScheduleMigrationRequest): Promise<ScheduleMigrationResponse> {
    return this.request<ScheduleMigrationResponse>('POST', '/api/v1/migration/intents', {
      body: data as unknown as Record<string, unknown>,
    })
  }

  /**
   * Register a new mentor
   */
  async registerMentor(registrationData: RegisterMentorRequest): Promise<RegisterMentorResponse> {
    return this.request<RegisterMentorResponse>('POST', '/api/v1/register-mentor', {
      body: registrationData as unknown as Record<string, unknown>,
    })
  }

  /**
   * Confirm a mentor's email address (public /mentor/confirm page,
   * draft-status registration flow)
   */
  async confirmMentorEmail(data: ConfirmMentorEmailRequest): Promise<ConfirmMentorEmailResponse> {
    return this.request<ConfirmMentorEmailResponse>('POST', '/api/v1/mentors/confirm', {
      body: data as unknown as Record<string, unknown>,
    })
  }

  /**
   * Re-send the confirmation email for an expired confirmation token
   */
  async resendMentorConfirmation(
    data: ConfirmMentorEmailRequest
  ): Promise<ConfirmMentorEmailResponse> {
    return this.request<ConfirmMentorEmailResponse>('POST', '/api/v1/mentors/confirm/resend', {
      body: data as unknown as Record<string, unknown>,
    })
  }

  /**
   * Check whether a username (public name for the slug) is available.
   * Public endpoint used by the registration form's live check.
   */
  async usernameAvailability(candidate: string): Promise<UsernameAvailabilityResult> {
    return this.request<UsernameAvailabilityResult>(
      'GET',
      `/api/v1/username/availability?u=${encodeURIComponent(candidate)}`
    )
  }

  // ============================================
  // Mentor Admin API Methods
  // ============================================

  /**
   * Make a request with cookie forwarding (for mentor admin auth)
   * Returns both the response data and headers (for Set-Cookie forwarding)
   */
  async requestWithCookies<T>(
    method: HttpMethod,
    path: string,
    options: RequestOptions & { cookies?: string } = {}
  ): Promise<{ data: T; headers: Headers }> {
    const url = `${this.baseURL}${path}`
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...options.headers,
    }

    // Forward cookies if provided
    if (options.cookies) {
      headers['Cookie'] = options.cookies
    }

    // Inject W3C Trace Context headers for distributed tracing
    propagation.inject(context.active(), headers)

    try {
      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), this.timeout)

      const response = await fetch(url, {
        method,
        headers,
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      })

      clearTimeout(timeoutId)

      if (!response.ok) {
        const errorText = await response.text()
        throw new HttpError(response.status, response.statusText, errorText)
      }

      const data = (await response.json()) as T
      return { data, headers: response.headers }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new Error(`Go API request timeout after ${this.timeout}ms: ${redactUrl(path)}`)
      }
      throw error
    }
  }

  /**
   * Mentee dashboard (D95): request a sign-in link. Public endpoint.
   */
  async menteeRequestLogin(email: string): Promise<{ success: boolean; message?: string }> {
    const { data } = await this.requestWithCookies<{ success: boolean; message?: string }>(
      'POST',
      '/api/v1/auth/mentee/request-login',
      { body: { email } }
    )
    return data
  }

  /** Verify a mentee sign-in token; the response carries the session Set-Cookie. */
  async menteeVerifyLogin(token: string): Promise<{
    data: { success: boolean; session?: MenteeSession; error?: string }
    headers: Headers
  }> {
    return this.requestWithCookies<{ success: boolean; session?: MenteeSession; error?: string }>(
      'POST',
      '/api/v1/auth/mentee/verify',
      { body: { token } }
    )
  }

  async menteeLogout(cookies?: string): Promise<{ data: { success: boolean }; headers: Headers }> {
    return this.requestWithCookies<{ success: boolean }>('POST', '/api/v1/auth/mentee/logout', {
      cookies,
    })
  }

  async menteeGetSession(
    cookies: string
  ): Promise<{ data: { success: boolean; session?: MenteeSession }; headers: Headers }> {
    return this.requestWithCookies<{ success: boolean; session?: MenteeSession }>(
      'GET',
      '/api/v1/auth/mentee/session',
      { cookies }
    )
  }

  async menteeGetRequests(cookies: string): Promise<MenteeRequestsResponse> {
    const { data } = await this.requestWithCookies<MenteeRequestsResponse>(
      'GET',
      '/api/v1/mentee/requests',
      { cookies }
    )
    return data
  }

  /** The request id travels in the body, never the URL (it is a legacy review capability). */
  async menteeSubmitReview(
    cookies: string,
    payload: MenteeSubmitReviewPayload
  ): Promise<{ success: boolean; reviewId?: string; error?: string }> {
    const { data } = await this.requestWithCookies<{
      success: boolean
      reviewId?: string
      error?: string
    }>('POST', '/api/v1/mentee/reviews', {
      cookies,
      body: payload as unknown as Record<string, unknown>,
    })
    return data
  }

  /**
   * Request mentor login (send magic link)
   * This is a public endpoint - no auth required
   */
  async mentorRequestLogin(email: string): Promise<{ success: boolean; message?: string }> {
    const { data } = await this.requestWithCookies<{ success: boolean; message?: string }>(
      'POST',
      '/api/v1/auth/mentor/request-login',
      { body: { email } }
    )
    return data
  }

  /**
   * Verify mentor login token
   * Returns response with Set-Cookie header for session
   */
  async mentorVerifyLogin(token: string): Promise<{
    data: { success: boolean; session?: MentorSession; error?: string }
    headers: Headers
  }> {
    return this.requestWithCookies<{ success: boolean; session?: MentorSession; error?: string }>(
      'POST',
      '/api/v1/auth/mentor/verify',
      { body: { token } }
    )
  }

  /**
   * Logout mentor (clear session)
   */
  async mentorLogout(cookies?: string): Promise<{ data: { success: boolean }; headers: Headers }> {
    return this.requestWithCookies<{ success: boolean }>('POST', '/api/v1/auth/mentor/logout', {
      cookies,
    })
  }

  /**
   * Get current mentor session
   */
  async mentorGetSession(
    cookies: string
  ): Promise<{ data: { success: boolean; session?: MentorSession }; headers: Headers }> {
    return this.requestWithCookies<{ success: boolean; session?: MentorSession }>(
      'GET',
      '/api/v1/auth/mentor/session',
      { cookies }
    )
  }

  /**
   * Get mentor's requests
   */
  async mentorGetRequests(
    cookies: string,
    group: 'active' | 'past'
  ): Promise<RequestsListResponse> {
    const { data } = await this.requestWithCookies<RequestsListResponse>(
      'GET',
      `/api/v1/mentor/requests?group=${group}`,
      { cookies }
    )
    return data
  }

  /**
   * Get single request by ID
   */
  async mentorGetRequestById(cookies: string, id: string): Promise<MentorClientRequest | null> {
    try {
      const { data } = await this.requestWithCookies<MentorClientRequest>(
        'GET',
        `/api/v1/mentor/requests/${encodeURIComponent(id)}`,
        { cookies }
      )
      return data
    } catch (error) {
      if (error instanceof HttpError && error.statusCode === 404) {
        return null
      }
      throw error
    }
  }

  /**
   * Update request status
   */
  async mentorUpdateRequestStatus(
    cookies: string,
    id: string,
    status: RequestStatus
  ): Promise<MentorClientRequest> {
    const { data } = await this.requestWithCookies<MentorClientRequest>(
      'POST',
      `/api/v1/mentor/requests/${encodeURIComponent(id)}/status`,
      { cookies, body: { status } }
    )
    return data
  }

  /**
   * Decline request
   */
  async mentorDeclineRequest(
    cookies: string,
    id: string,
    payload: DeclineRequestPayload
  ): Promise<MentorClientRequest> {
    const { data } = await this.requestWithCookies<MentorClientRequest>(
      'POST',
      `/api/v1/mentor/requests/${encodeURIComponent(id)}/decline`,
      { cookies, body: payload as unknown as Record<string, unknown> }
    )
    return data
  }

  /**
   * Get mentor's own profile (using session auth)
   */
  async mentorGetProfile(cookies: string): Promise<{ mentor: MentorWithSecureFields }> {
    const { data } = await this.requestWithCookies<{ mentor: MentorWithSecureFields }>(
      'GET',
      '/api/v1/mentor/profile',
      { cookies }
    )
    return data
  }

  /**
   * Save mentor's own profile (using session auth)
   */
  async mentorSaveProfile(
    cookies: string,
    profileData: SaveProfileRequest
  ): Promise<SaveProfileResponse> {
    const { data } = await this.requestWithCookies<SaveProfileResponse>(
      'POST',
      '/api/v1/mentor/profile',
      { cookies, body: profileData as unknown as Record<string, unknown> }
    )
    return data
  }

  /**
   * Update mentor's own profile visibility status (using session auth)
   */
  async mentorUpdateProfileStatus(
    cookies: string,
    payload: UpdateProfileStatusRequest
  ): Promise<UpdateProfileStatusResponse> {
    const { data } = await this.requestWithCookies<UpdateProfileStatusResponse>(
      'POST',
      '/api/v1/mentor/profile/status',
      { cookies, body: payload as unknown as Record<string, unknown> }
    )
    return data
  }

  /**
   * Submit mentor's own draft profile for review (using session auth).
   * Only valid while the profile is in 'draft' — moves it to 'pending'.
   */
  async mentorSubmitProfile(cookies: string): Promise<SubmitProfileResponse> {
    const { data } = await this.requestWithCookies<SubmitProfileResponse>(
      'POST',
      '/api/v1/mentor/profile/submit',
      { cookies }
    )
    return data
  }

  /**
   * Delete the mentor's own profile (D70). The body carries the username the
   * mentor retyped to confirm; the Go API verifies it against the session's own
   * profile, so it confirms rather than selects.
   */
  async mentorDeleteProfile(
    cookies: string,
    payload: DeleteProfileRequest
  ): Promise<DeleteProfileResponse> {
    const { data } = await this.requestWithCookies<DeleteProfileResponse>(
      'POST',
      '/api/v1/mentor/profile/delete',
      { cookies, body: payload as unknown as Record<string, unknown> }
    )
    return data
  }

  /**
   * Upload mentor's profile picture (using session auth)
   */
  async mentorUploadProfilePicture(
    cookies: string,
    imageData: UploadProfilePictureRequest
  ): Promise<UploadProfilePictureResponse> {
    const { data } = await this.requestWithCookies<UploadProfilePictureResponse>(
      'POST',
      '/api/v1/mentor/profile/picture',
      { cookies, body: imageData as unknown as Record<string, unknown> }
    )
    return data
  }

  /**
   * Get the mentor's current username and cooldown state (session auth).
   */
  async mentorGetUsernameStatus(cookies: string): Promise<UsernameStatusResponse> {
    const { data } = await this.requestWithCookies<UsernameStatusResponse>(
      'GET',
      '/api/v1/mentor/username',
      { cookies }
    )
    return data
  }

  /**
   * Check username availability for the current mentor (session auth).
   * The mentor's own current/retired usernames read as available.
   */
  async mentorUsernameAvailability(
    cookies: string,
    candidate: string
  ): Promise<UsernameAvailabilityResult> {
    const { data } = await this.requestWithCookies<UsernameAvailabilityResult>(
      'GET',
      `/api/v1/mentor/username/availability?u=${encodeURIComponent(candidate)}`,
      { cookies }
    )
    return data
  }

  /**
   * Change the mentor's own username (session auth; 14-day cooldown enforced
   * server-side). This is a breaking change — old links redirect for 2 hops.
   */
  async mentorChangeUsername(cookies: string, username: string): Promise<ChangeUsernameResponse> {
    const { data } = await this.requestWithCookies<ChangeUsernameResponse>(
      'POST',
      '/api/v1/mentor/username',
      { cookies, body: { username } }
    )
    return data
  }

  // ============================================
  // Admin Moderation API Methods
  // ============================================

  async adminRequestLogin(email: string): Promise<{ success: boolean; message?: string }> {
    const { data } = await this.requestWithCookies<{ success: boolean; message?: string }>(
      'POST',
      '/api/v1/auth/admin/request-login',
      { body: { email } }
    )
    return data
  }

  async adminVerifyLogin(token: string): Promise<{
    data: { success: boolean; session?: AdminSession; error?: string }
    headers: Headers
  }> {
    return this.requestWithCookies<{ success: boolean; session?: AdminSession; error?: string }>(
      'POST',
      '/api/v1/auth/admin/verify',
      { body: { token } }
    )
  }

  async adminLogout(cookies?: string): Promise<{ data: { success: boolean }; headers: Headers }> {
    return this.requestWithCookies<{ success: boolean }>('POST', '/api/v1/auth/admin/logout', {
      cookies,
    })
  }

  async adminGetSession(
    cookies: string
  ): Promise<{ data: { success: boolean; session?: AdminSession }; headers: Headers }> {
    return this.requestWithCookies<{ success: boolean; session?: AdminSession }>(
      'GET',
      '/api/v1/auth/admin/session',
      { cookies }
    )
  }

  async adminListMentors(
    cookies: string,
    status: MentorModerationFilter
  ): Promise<AdminMentorsListResponse> {
    const { data } = await this.requestWithCookies<AdminMentorsListResponse>(
      'GET',
      `/api/v1/admin/mentors?status=${status}`,
      { cookies }
    )
    return data
  }

  async adminGetMentorById(cookies: string, mentorId: string): Promise<AdminMentorDetails | null> {
    try {
      const { data } = await this.requestWithCookies<AdminMentorResponse>(
        'GET',
        `/api/v1/admin/mentors/${encodeURIComponent(mentorId)}`,
        { cookies }
      )
      return data.mentor
    } catch (error) {
      if (error instanceof HttpError && error.statusCode === 404) {
        return null
      }
      throw error
    }
  }

  async adminUpdateMentor(
    cookies: string,
    mentorId: string,
    profileData: AdminMentorProfileUpdateRequest
  ): Promise<AdminMentorDetails> {
    const { data } = await this.requestWithCookies<AdminMentorResponse>(
      'POST',
      `/api/v1/admin/mentors/${encodeURIComponent(mentorId)}`,
      { cookies, body: profileData as unknown as Record<string, unknown> }
    )
    return data.mentor
  }

  async adminApproveMentor(cookies: string, mentorId: string): Promise<AdminMentorDetails> {
    const { data } = await this.requestWithCookies<AdminMentorResponse>(
      'POST',
      `/api/v1/admin/mentors/${encodeURIComponent(mentorId)}/approve`,
      { cookies }
    )
    return data.mentor
  }

  async adminDeclineMentor(cookies: string, mentorId: string): Promise<AdminMentorDetails> {
    const { data } = await this.requestWithCookies<AdminMentorResponse>(
      'POST',
      `/api/v1/admin/mentors/${encodeURIComponent(mentorId)}/decline`,
      { cookies }
    )
    return data.mentor
  }

  /**
   * Return a pending mentor profile to draft with a required reviewer note.
   * The Go API answers 409 when the mentor has ever been activated.
   */
  async adminReturnMentor(
    cookies: string,
    mentorId: string,
    payload: AdminMentorReturnRequest
  ): Promise<AdminMentorDetails> {
    const { data } = await this.requestWithCookies<AdminMentorResponse>(
      'POST',
      `/api/v1/admin/mentors/${encodeURIComponent(mentorId)}/return`,
      { cookies, body: payload as unknown as Record<string, unknown> }
    )
    return data.mentor
  }

  /**
   * Delete a mentor's profile as an admin (D70). Body carries the target's
   * username, retyped by the admin.
   */
  async adminDeleteMentor(
    cookies: string,
    mentorId: string,
    payload: AdminMentorDeleteRequest
  ): Promise<AdminMentorDetails> {
    const { data } = await this.requestWithCookies<AdminMentorResponse>(
      'POST',
      `/api/v1/admin/mentors/${encodeURIComponent(mentorId)}/delete`,
      { cookies, body: payload as unknown as Record<string, unknown> }
    )
    return data.mentor
  }

  /** Restore a deleted profile to 'inactive' — the only exit from deletion. */
  async adminRestoreMentor(cookies: string, mentorId: string): Promise<AdminMentorDetails> {
    const { data } = await this.requestWithCookies<AdminMentorResponse>(
      'POST',
      `/api/v1/admin/mentors/${encodeURIComponent(mentorId)}/restore`,
      { cookies }
    )
    return data.mentor
  }

  async adminUpdateMentorStatus(
    cookies: string,
    mentorId: string,
    payload: AdminStatusUpdateRequest
  ): Promise<AdminMentorDetails> {
    const { data } = await this.requestWithCookies<AdminMentorResponse>(
      'POST',
      `/api/v1/admin/mentors/${encodeURIComponent(mentorId)}/status`,
      { cookies, body: payload as unknown as Record<string, unknown> }
    )
    return data.mentor
  }

  async adminUploadMentorPicture(
    cookies: string,
    mentorId: string,
    imageData: UploadProfilePictureRequest
  ): Promise<UploadProfilePictureResponse> {
    const { data } = await this.requestWithCookies<UploadProfilePictureResponse>(
      'POST',
      `/api/v1/admin/mentors/${encodeURIComponent(mentorId)}/picture`,
      { cookies, body: imageData as unknown as Record<string, unknown> }
    )
    return data
  }

  /**
   * Check username availability for a mentor from the admin panel (admin auth).
   */
  async adminUsernameAvailability(
    cookies: string,
    mentorId: string,
    candidate: string
  ): Promise<UsernameAvailabilityResult> {
    const { data } = await this.requestWithCookies<UsernameAvailabilityResult>(
      'GET',
      `/api/v1/admin/mentors/${encodeURIComponent(mentorId)}/username/availability?u=${encodeURIComponent(candidate)}`,
      { cookies }
    )
    return data
  }

  /**
   * Change a mentor's username from the admin panel (admin auth; no cooldown,
   * goes through the same history/redirect machinery as the mentor flow).
   */
  async adminChangeUsername(
    cookies: string,
    mentorId: string,
    username: string
  ): Promise<ChangeUsernameResponse> {
    const { data } = await this.requestWithCookies<ChangeUsernameResponse>(
      'POST',
      `/api/v1/admin/mentors/${encodeURIComponent(mentorId)}/username`,
      { cookies, body: { username } }
    )
    return data
  }

  /** One page of every mentee request, newest first (admin auth, D92). */
  async adminListRequests(
    cookies: string,
    query: AdminRequestListQuery
  ): Promise<AdminRequestsPage> {
    const params = new URLSearchParams()
    if (query.page !== undefined) params.set('page', String(query.page))
    if (query.pageSize !== undefined) params.set('pageSize', String(query.pageSize))
    if (query.status) params.set('status', query.status)
    if (query.mentor) params.set('mentor', query.mentor)
    if (query.menteeEmail) params.set('menteeEmail', query.menteeEmail)
    const qs = params.toString()
    const { data } = await this.requestWithCookies<AdminRequestsPage>(
      'GET',
      `/api/v1/admin/requests${qs ? `?${qs}` : ''}`,
      { cookies }
    )
    return data
  }

  async adminGetRequest(cookies: string, requestId: string): Promise<AdminClientRequest | null> {
    try {
      const { data } = await this.requestWithCookies<{ request: AdminClientRequest }>(
        'GET',
        `/api/v1/admin/requests/${encodeURIComponent(requestId)}`,
        { cookies }
      )
      return data.request
    } catch (error) {
      if (error instanceof HttpError && error.statusCode === 404) {
        return null
      }
      throw error
    }
  }

  /**
   * Override a request's status from the admin panel. The backend accepts any
   * status here, including moves out of a terminal one.
   */
  async adminUpdateRequestStatus(
    cookies: string,
    requestId: string,
    status: RequestStatus,
    expectedStatus?: RequestStatus
  ): Promise<AdminClientRequest> {
    const { data } = await this.requestWithCookies<{ request: AdminClientRequest }>(
      'POST',
      `/api/v1/admin/requests/${encodeURIComponent(requestId)}/status`,
      { cookies, body: expectedStatus ? { status, expectedStatus } : { status } }
    )
    return data.request
  }
}

// Singleton instance
let clientInstance: GoApiClient | null = null

/**
 * Get or create the Go API client singleton
 */
export function getGoApiClient(): GoApiClient {
  if (!clientInstance) {
    const baseURL = process.env.NEXT_PUBLIC_GO_API_URL || 'http://localhost:8081'
    const token = process.env.GO_API_INTERNAL_TOKEN || ''

    if (!token) {
      console.warn('GO_API_INTERNAL_TOKEN not set, API calls may fail')
    }

    clientInstance = new GoApiClient(baseURL, token)
  }
  return clientInstance
}

export default GoApiClient
