package worker

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/openmentor-io/openmentor/api/internal/models"
	"github.com/openmentor-io/openmentor/api/internal/repository"
)

// insertActiveMentor creates a live mentor the pending-age crons can select.
func insertActiveMentor(t *testing.T, repo *Repository, slug string) string {
	t.Helper()

	var id string
	err := repo.pool.QueryRow(context.Background(), `
		INSERT INTO mentors (slug, name, status, email)
		VALUES ($1, 'Pending Age Test', 'active', $2)
		RETURNING id
	`, slug, slug+"@example.com").Scan(&id)
	require.NoError(t, err)
	t.Cleanup(func() {
		_, _ = repo.pool.Exec(context.Background(), `DELETE FROM client_requests WHERE mentor_id = $1`, id)
		_, _ = repo.pool.Exec(context.Background(), `DELETE FROM mentors WHERE id = $1`, id)
	})
	return id
}

// insertAgedRequest creates a request 60 days old, last moved 60 days ago.
func insertAgedRequest(t *testing.T, repo *Repository, mentorID, status string) string {
	t.Helper()

	var id string
	err := repo.pool.QueryRow(context.Background(), `
		INSERT INTO client_requests (mentor_id, name, email, status, created_at, status_changed_at)
		VALUES ($1, 'Mentee', 'mentee@example.com', $2, NOW() - INTERVAL '60 days', NOW() - INTERVAL '60 days')
		RETURNING id
	`, mentorID, status).Scan(&id)
	require.NoError(t, err)
	return id
}

func mentorIDs(mentors []JobMentor) []string {
	ids := make([]string, 0, len(mentors))
	for _, m := range mentors {
		ids = append(ids, m.ID)
	}
	return ids
}

// An admin reopening an old request (D92) must restart its pending clock: the
// override is silent by design, and measuring from created_at would make the
// next cron pass nag the mentor about it, or deactivate them, at once.
func TestPendingAgeIsMeasuredFromTheLastStatusChange(t *testing.T) {
	repo := testRepository(t)
	ctx := context.Background()

	staleMentor := insertActiveMentor(t, repo, "pending-age-stale")
	insertAgedRequest(t, repo, staleMentor, "pending")

	reopenedMentor := insertActiveMentor(t, repo, "pending-age-reopened")
	reopened := insertAgedRequest(t, repo, reopenedMentor, "done")
	applied, err := repository.NewClientRequestRepository(repo.pool).
		UpdateStatus(ctx, reopened, models.StatusDone, models.StatusPending)
	require.NoError(t, err)
	require.True(t, applied)

	reminded, err := repo.ListMentorsWithStalePendingRequests(ctx)
	require.NoError(t, err)
	assert.Contains(t, mentorIDs(reminded), staleMentor, "a genuinely old pending request still gets a reminder")
	assert.NotContains(t, mentorIDs(reminded), reopenedMentor, "a just-reopened request is not stale")

	staleRequests, err := repo.ListStalePendingRequests(ctx, staleMentor)
	require.NoError(t, err)
	require.Len(t, staleRequests, 1)
	assert.Equal(t, 60, staleRequests[0].DaysAgo)

	reopenedRequests, err := repo.ListStalePendingRequests(ctx, reopenedMentor)
	require.NoError(t, err)
	assert.Empty(t, reopenedRequests)

	toDeactivate, err := repo.ListMentorsToDeactivate(ctx)
	require.NoError(t, err)
	assert.Contains(t, mentorIDs(toDeactivate), staleMentor, "30-day deactivation still fires on an old pending request")
	assert.NotContains(t, mentorIDs(toDeactivate), reopenedMentor, "an admin reopen must not deactivate the mentor")
}
