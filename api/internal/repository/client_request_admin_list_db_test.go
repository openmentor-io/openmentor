package repository

import (
	"context"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/openmentor-io/openmentor/api/internal/models"
	"github.com/openmentor-io/openmentor/api/test/dbtest"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// The global admin requests list (D92) is a filter, a sort and a LEFT JOIN in
// SQL, so it is proved against Postgres. The database is shared with other
// packages' tests, so every assertion is scoped by a per-run token rather than
// by assuming the table holds only this test's rows.
//
// Requires a database (see the dbtest package docs); skips without one.

// adminListToken is letters only, so a legacy-id search (digits) can never
// match a seeded name or email by substring.
func adminListToken() string {
	digits := strconv.FormatInt(time.Now().UnixNano(), 10)
	letters := make([]byte, len(digits))
	for i := range digits {
		letters[i] = 'a' + (digits[i] - '0')
	}
	return string(letters)
}

func seedAdminListMentor(t *testing.T, pool *pgxpool.Pool, slug, name, email string) (id string, legacyID int64) {
	t.Helper()

	err := pool.QueryRow(context.Background(), `
		INSERT INTO mentors (slug, name, email, status) VALUES ($1, $2, $3, 'active')
		RETURNING id, legacy_id
	`, slug, name, email).Scan(&id, &legacyID)
	require.NoError(t, err)
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM mentors WHERE id = $1`, id)
	})
	return id, legacyID
}

// seedAdminListRequest inserts a request with an explicit created_at; a nil
// mentorID makes an orphaned request.
func seedAdminListRequest(t *testing.T, pool *pgxpool.Pool, mentorID *string, menteeEmail string, createdAt time.Time) string {
	t.Helper()

	var id string
	err := pool.QueryRow(context.Background(), `
		INSERT INTO client_requests (mentor_id, email, name, description, level, status, created_at)
		VALUES ($1, $2, 'Mentee', 'help please', 'junior', 'pending', $3)
		RETURNING id
	`, mentorID, menteeEmail, createdAt).Scan(&id)
	require.NoError(t, err)
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM client_requests WHERE id = $1`, id)
	})
	return id
}

func adminRequestIDs(requests []*models.AdminClientRequest) []string {
	ids := make([]string, 0, len(requests))
	for _, r := range requests {
		ids = append(ids, r.ID)
	}
	return ids
}

func adminFilter(mentor, menteeEmail string) models.AdminRequestListFilter {
	return models.AdminRequestListFilter{Mentor: mentor, MenteeEmail: menteeEmail, Page: 1, PageSize: models.AdminRequestsMaxPageSize}
}

func TestListForAdminOrdersNewestFirstAndPaginates(t *testing.T) {
	pool := dbtest.Pool(t)
	repo := NewClientRequestRepository(pool)
	ctx := context.Background()
	tok := adminListToken()
	mentorID, _ := seedAdminListMentor(t, pool, "admin-list-order-"+tok, "Order "+tok, "order-"+tok+"@example.test")

	base := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	oldest := seedAdminListRequest(t, pool, &mentorID, "a@example.test", base)
	newest := seedAdminListRequest(t, pool, &mentorID, "b@example.test", base.Add(2*time.Hour))
	// Two requests created at the same instant: the id tiebreak decides, so a
	// page boundary between them is stable.
	tieA := seedAdminListRequest(t, pool, &mentorID, "c@example.test", base.Add(time.Hour))
	tieB := seedAdminListRequest(t, pool, &mentorID, "d@example.test", base.Add(time.Hour))
	tieHigh, tieLow := tieA, tieB
	if tieB > tieA {
		tieHigh, tieLow = tieB, tieA
	}

	all, total, err := repo.ListForAdmin(ctx, adminFilter(mentorID, ""))
	require.NoError(t, err)
	assert.Equal(t, 4, total)
	assert.Equal(t, []string{newest, tieHigh, tieLow, oldest}, adminRequestIDs(all))

	filter := adminFilter(mentorID, "")
	filter.PageSize = 3
	page1, total1, err := repo.ListForAdmin(ctx, filter)
	require.NoError(t, err)
	filter.Page = 2
	page2, total2, err := repo.ListForAdmin(ctx, filter)
	require.NoError(t, err)
	filter.Page = 3
	page3, total3, err := repo.ListForAdmin(ctx, filter)
	require.NoError(t, err)

	assert.Equal(t, []string{newest, tieHigh, tieLow}, adminRequestIDs(page1))
	assert.Equal(t, []string{oldest}, adminRequestIDs(page2))
	assert.Empty(t, page3, "a page past the end is empty, not an error")
	assert.NotNil(t, page3)
	assert.Equal(t, []int{4, 4, 4}, []int{total1, total2, total3}, "total counts every match, not the page")
}

func TestListForAdminMentorFilter(t *testing.T) {
	pool := dbtest.Pool(t)
	repo := NewClientRequestRepository(pool)
	ctx := context.Background()
	tok := adminListToken()
	now := time.Now().UTC()

	mentorID, legacyID := seedAdminListMentor(t, pool, "admin-list-mentor-"+tok, "Grace Hopper "+tok, "grace-"+tok+"@example.test")
	otherID, _ := seedAdminListMentor(t, pool, "admin-list-other-"+tok, "Alan Turing "+tok, "alan-"+tok+"@example.test")
	mine := seedAdminListRequest(t, pool, &mentorID, "m1@example.test", now)
	theirs := seedAdminListRequest(t, pool, &otherID, "m2@example.test", now)

	for name, q := range map[string]string{
		"uuid":            mentorID,
		"uppercase uuid":  strings.ToUpper(mentorID),
		"legacy id":       strconv.FormatInt(legacyID, 10),
		"email substring": "GRACE-" + tok,
		"name substring":  "hopper " + tok,
	} {
		t.Run(name, func(t *testing.T) {
			got, total, err := repo.ListForAdmin(ctx, adminFilter(q, ""))
			require.NoError(t, err)
			assert.Contains(t, adminRequestIDs(got), mine)
			assert.NotContains(t, adminRequestIDs(got), theirs)
			assert.GreaterOrEqual(t, total, 1)
			for _, r := range got {
				if r.ID == mine {
					require.NotNil(t, r.Mentor)
					assert.Equal(t, models.AdminRequestMentor{
						ID: mentorID, Name: "Grace Hopper " + tok, Email: "grace-" + tok + "@example.test", Slug: "admin-list-mentor-" + tok,
					}, *r.Mentor)
				}
			}
		})
	}

	// A UUID matches exactly, never as a substring of something else.
	got, total, err := repo.ListForAdmin(ctx, adminFilter("00000000-0000-0000-0000-000000000000", ""))
	require.NoError(t, err)
	assert.Empty(t, got)
	assert.Zero(t, total)
}

func TestListForAdminMenteeEmailAndStatusFilters(t *testing.T) {
	pool := dbtest.Pool(t)
	repo := NewClientRequestRepository(pool)
	ctx := context.Background()
	tok := adminListToken()
	mentorID, _ := seedAdminListMentor(t, pool, "admin-list-mentee-"+tok, "Mentee Filter "+tok, "mf-"+tok+"@example.test")

	match := seedAdminListRequest(t, pool, &mentorID, "Mentee.One+"+tok+"@Example.test", time.Now())
	seedAdminListRequest(t, pool, &mentorID, "someone-else-"+tok+"x@example.test", time.Now())

	got, total, err := repo.ListForAdmin(ctx, adminFilter("", "one+"+tok))
	require.NoError(t, err)
	assert.Equal(t, []string{match}, adminRequestIDs(got), "mentee email matches case-insensitively by substring")
	assert.Equal(t, 1, total)

	_, err = pool.Exec(ctx, `UPDATE client_requests SET status = 'declined' WHERE id = $1`, match)
	require.NoError(t, err)

	filter := adminFilter(mentorID, "")
	filter.Status = models.StatusDeclined
	got, total, err = repo.ListForAdmin(ctx, filter)
	require.NoError(t, err)
	assert.Equal(t, []string{match}, adminRequestIDs(got))
	assert.Equal(t, 1, total)
}

// TestListForAdminEscapesLikeWildcards: admin search text is matched
// literally. Unescaped, "%" and "_" are LIKE wildcards and a search for
// "50%_off" would also match "50 percent off".
func TestListForAdminEscapesLikeWildcards(t *testing.T) {
	pool := dbtest.Pool(t)
	repo := NewClientRequestRepository(pool)
	ctx := context.Background()
	tok := adminListToken()
	now := time.Now()

	literalID, _ := seedAdminListMentor(t, pool, "admin-list-like-a-"+tok, "Pct 50%_off "+tok, "like-a-"+tok+"@example.test")
	decoyID, _ := seedAdminListMentor(t, pool, "admin-list-like-b-"+tok, "Pct 50 percent off "+tok, "like-b-"+tok+"@example.test")
	literal := seedAdminListRequest(t, pool, &literalID, "x_y-"+tok+"@example.test", now)
	decoy := seedAdminListRequest(t, pool, &decoyID, "xzy-"+tok+"@example.test", now)

	got, _, err := repo.ListForAdmin(ctx, adminFilter("50%_off "+tok, ""))
	require.NoError(t, err)
	assert.Equal(t, []string{literal}, adminRequestIDs(got), "'%%' and '_' in the mentor filter match literally")

	got, _, err = repo.ListForAdmin(ctx, adminFilter("", "x_y-"+tok))
	require.NoError(t, err)
	assert.Equal(t, []string{literal}, adminRequestIDs(got), "'_' in the mentee filter matches literally")
	assert.NotContains(t, adminRequestIDs(got), decoy)

	// A lone backslash is escaped too, rather than producing an invalid pattern.
	_, _, err = repo.ListForAdmin(ctx, adminFilter(`\`, `\`))
	require.NoError(t, err)
}

// TestAdminReadsOfAnOrphanedRequest: the mentor FK is ON DELETE SET NULL, so a
// request can outlive its mentor. It must still list and open, with mentor null.
func TestAdminReadsOfAnOrphanedRequest(t *testing.T) {
	pool := dbtest.Pool(t)
	repo := NewClientRequestRepository(pool)
	ctx := context.Background()
	tok := adminListToken()

	orphan := seedAdminListRequest(t, pool, nil, "orphan-"+tok+"@example.test", time.Now())

	got, total, err := repo.ListForAdmin(ctx, adminFilter("", "orphan-"+tok))
	require.NoError(t, err)
	require.Equal(t, []string{orphan}, adminRequestIDs(got))
	assert.Equal(t, 1, total)
	assert.Nil(t, got[0].Mentor)
	assert.Empty(t, got[0].MentorID)

	one, err := repo.GetByIDForAdmin(ctx, orphan)
	require.NoError(t, err)
	assert.Nil(t, one.Mentor)
}

func TestGetByIDForAdmin(t *testing.T) {
	pool := dbtest.Pool(t)
	repo := NewClientRequestRepository(pool)
	ctx := context.Background()
	tok := adminListToken()
	mentorID, _ := seedAdminListMentor(t, pool, "admin-get-"+tok, "Get "+tok, "get-mentor-"+tok+"@example.test")
	id := seedAdminListRequest(t, pool, &mentorID, "get-"+tok+"@example.test", time.Now())

	got, err := repo.GetByIDForAdmin(ctx, id)
	require.NoError(t, err)
	assert.Equal(t, id, got.ID)
	require.NotNil(t, got.Mentor)
	assert.Equal(t, mentorID, got.Mentor.ID)

	_, err = repo.GetByIDForAdmin(ctx, "00000000-0000-0000-0000-0000000000fe")
	assert.ErrorIs(t, err, pgx.ErrNoRows)
}
