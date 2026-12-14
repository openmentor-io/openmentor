import type { ReactNode } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { AdminClientRequest } from '@/types'

const mockReplace = jest.fn()
const mockRouter = {
  pathname: '/admin/requests',
  query: {} as Record<string, string>,
  isReady: true,
  replace: mockReplace,
  push: jest.fn(),
}
jest.mock('next/router', () => ({ useRouter: () => mockRouter }))

// One object for every render, as the real context provides: the pages'
// effects depend on it, and a fresh one per render would refetch forever.
const mockAuth = { isAuthenticated: true, isLoading: false, session: { role: 'admin' } }
jest.mock('@/components/admin-moderation', () => ({
  AdminAuthProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  AdminLayout: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  useAdminAuth: () => mockAuth,
}))

const mockGetAdminRequests = jest.fn()
const mockGetAdminRequest = jest.fn()
const mockUpdateAdminRequestStatus = jest.fn()
jest.mock('@/lib/admin-moderation-api', () => {
  const actual = jest.requireActual('@/lib/admin-moderation-api')
  return {
    ApiError: actual.ApiError,
    getAdminRequests: (...args: unknown[]) => mockGetAdminRequests(...args),
    getAdminRequest: (...args: unknown[]) => mockGetAdminRequest(...args),
    updateAdminRequestStatus: (...args: unknown[]) => mockUpdateAdminRequestStatus(...args),
  }
})

import { ApiError } from '@/lib/admin-moderation-api'
import AdminRequestsListPage from '@/pages/admin/requests/index'
import AdminRequestDetailsPage from '@/pages/admin/requests/[requestId]'

const REQUEST_ID = '0b7e2a52-4c1d-4f7a-9d1e-3a2b1c0d9e8f'

function requestWith(status: AdminClientRequest['status']): AdminClientRequest {
  return {
    id: REQUEST_ID,
    email: 'mentee@example.com',
    name: 'Mentee',
    contact: '',
    details: 'Help',
    level: '',
    status,
    createdAt: '2026-12-01T10:00:00Z',
    modifiedAt: '2026-12-01T10:00:00Z',
    statusChangedAt: null,
    scheduledAt: null,
    review: null,
    declineReason: null,
    declineComment: null,
    mentorId: 'mentor-1',
    mentor: null,
  } as unknown as AdminClientRequest
}

beforeEach(() => {
  jest.clearAllMocks()
  mockRouter.query = {}
})

describe('admin requests list page', () => {
  it('moves to the last page when the requested one is past the end', async () => {
    mockRouter.query = { page: '9', status: 'pending' }
    mockGetAdminRequests.mockResolvedValue({ requests: [], total: 30, page: 9, pageSize: 25 })

    render(<AdminRequestsListPage />)

    await waitFor(() =>
      expect(mockReplace).toHaveBeenCalledWith(
        { pathname: '/admin/requests', query: { status: 'pending', page: '2' } },
        undefined,
        { shallow: true },
      ),
    )
  })

  it('caps the page number at what the API accepts', async () => {
    mockRouter.query = { page: '999999' }
    mockGetAdminRequests.mockResolvedValue({ requests: [], total: 0, page: 100000, pageSize: 25 })

    render(<AdminRequestsListPage />)

    await waitFor(() => expect(mockGetAdminRequests).toHaveBeenCalled())
    expect(mockGetAdminRequests.mock.calls[0][0].page).toBe(100000)
  })

  it('sends an expired session to the login page', async () => {
    mockGetAdminRequests.mockRejectedValue(new ApiError('Unauthorized', 401))

    render(<AdminRequestsListPage />)

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/admin/login'))
  })
})

describe('admin request details page', () => {
  beforeEach(() => {
    mockRouter.query = { requestId: REQUEST_ID }
  })

  it('sends an expired session to the login page', async () => {
    mockGetAdminRequest.mockRejectedValue(new ApiError('Unauthorized', 401))

    render(<AdminRequestDetailsPage />)

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/admin/login'))
  })

  it('sends the displayed status and shows the fresh one on a conflict', async () => {
    mockGetAdminRequest
      .mockResolvedValueOnce(requestWith('done'))
      .mockResolvedValueOnce(requestWith('working'))
    mockUpdateAdminRequestStatus.mockRejectedValue(new ApiError('Conflict', 409))

    render(<AdminRequestDetailsPage />)
    const pending = await screen.findByRole('button', { name: 'Pending' })
    await act(async () => {
      fireEvent.click(pending)
    })

    expect(mockUpdateAdminRequestStatus).toHaveBeenCalledWith(REQUEST_ID, 'pending', 'done')
    expect(await screen.findByRole('alert')).toHaveTextContent('it is now "In progress"')
    expect(screen.getByRole('button', { name: 'In progress', pressed: true })).toBeInTheDocument()
  })
})
