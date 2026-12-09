import GoApiClient from '@/lib/go-api-client'

describe('GoApiClient timeout errors', () => {
  const originalFetch = global.fetch

  beforeEach(() => {
    const abort = new Error('The operation was aborted')
    abort.name = 'AbortError'
    global.fetch = jest.fn().mockRejectedValue(abort) as unknown as typeof fetch
  })

  afterEach(() => {
    global.fetch = originalFetch
  })

  // The message goes to Loki through logError; the admin list filters carry a
  // mentor name and a mentee email.
  it('keeps the admin request filters out of the error message', async () => {
    const client = new GoApiClient('http://api:8081', 'internal')

    const failure = client.adminListRequests('session=1', {
      page: 2,
      mentor: 'Grace',
      menteeEmail: 'a@b.c',
    })

    await expect(failure).rejects.toThrow(
      /: \/api\/v1\/admin\/requests\?page=2&mentor=\[REDACTED\]&menteeEmail=\[REDACTED\]$/,
    )
  })
})
