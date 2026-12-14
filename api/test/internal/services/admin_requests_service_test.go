package services_test

import (
	"context"
	"errors"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/openmentor-io/openmentor/api/internal/models"
	"github.com/openmentor-io/openmentor/api/internal/services"
)

const adminTestRequestID = "0b7e2a52-4c1d-4f7a-9d1e-3a2b1c0d9e8f"

// adminRequestsMockRepo implements services.AdminRequestsRepository.
type adminRequestsMockRepo struct {
	request   *models.AdminClientRequest
	list      []*models.AdminClientRequest
	listTotal int
	getErr    error
	// reReadErr is returned by the read that follows a successful write.
	reReadErr  error
	listErr    error
	updErr     error
	listFilter *models.AdminRequestListFilter

	updatedTo     models.RequestStatus
	updatedFrom   models.RequestStatus
	updateCalled  bool
	getByIDCalled int
	// notApplied makes the compare-and-set write match no row, the way a
	// concurrent transition does (C3).
	notApplied bool
}

func (m *adminRequestsMockRepo) ListForAdmin(ctx context.Context, filter models.AdminRequestListFilter) ([]*models.AdminClientRequest, int, error) {
	m.listFilter = &filter
	if m.listErr != nil {
		return nil, 0, m.listErr
	}
	return m.list, m.listTotal, nil
}

func (m *adminRequestsMockRepo) GetByIDForAdmin(ctx context.Context, id string) (*models.AdminClientRequest, error) {
	m.getByIDCalled++
	if m.updateCalled && m.reReadErr != nil {
		return nil, m.reReadErr
	}
	if m.getErr != nil {
		return nil, m.getErr
	}
	return m.request, nil
}

func (m *adminRequestsMockRepo) UpdateStatus(
	ctx context.Context,
	id string,
	expected, status models.RequestStatus,
) (bool, error) {

	if m.updErr != nil {
		return false, m.updErr
	}
	m.updateCalled = true
	m.updatedTo = status
	m.updatedFrom = expected
	if m.notApplied {
		return false, nil
	}
	// Reflect the write so the service's re-fetch returns the new state.
	if m.request != nil {
		m.request.Status = status
	}
	return true, nil
}

var _ services.AdminRequestsRepository = (*adminRequestsMockRepo)(nil)

func requestOf(status models.RequestStatus) *models.AdminClientRequest {
	return &models.AdminClientRequest{
		MentorClientRequest: models.MentorClientRequest{ID: adminTestRequestID, MentorID: "mentor-1", Status: status},
		Mentor:              &models.AdminRequestMentor{ID: "mentor-1", Name: "Mentor"},
	}
}

func validListFilter() models.AdminRequestListFilter {
	return models.AdminRequestListFilter{Page: 1, PageSize: models.AdminRequestsDefaultPageSize}
}

// TestAdminRequestsService_UpdateRequestStatus_FromTerminal is the point of the
// whole endpoint: an admin can move a request back out of a terminal status,
// which the mentor-facing flow rejects.
func TestAdminRequestsService_UpdateRequestStatus_FromTerminal(t *testing.T) {
	terminalStatuses := []models.RequestStatus{
		models.StatusDone,
		models.StatusDeclined,
		models.StatusUnavailable,
	}

	for _, from := range terminalStatuses {
		t.Run(string(from), func(t *testing.T) {
			repo := &adminRequestsMockRepo{request: requestOf(from)}
			tracker := &capturingTracker{}
			svc := services.NewAdminRequestsService(repo, tracker)

			updated, err := svc.UpdateRequestStatus(context.Background(), adminSession(models.ModeratorRoleAdmin), adminTestRequestID, models.StatusWorking, "")
			if err != nil {
				t.Fatalf("UpdateRequestStatus() error = %v", err)
			}
			if !repo.updateCalled || repo.updatedTo != models.StatusWorking {
				t.Errorf("expected status written as working, got called=%v to=%q", repo.updateCalled, repo.updatedTo)
			}
			if updated.Status != models.StatusWorking {
				t.Errorf("expected returned request in working, got %q", updated.Status)
			}
			if updated.Mentor == nil || updated.Mentor.ID != "mentor-1" {
				t.Errorf("expected the re-read request to carry its mentor, got %+v", updated.Mentor)
			}

			event := tracker.last()
			if event == nil || event.event != "admin_request_status_updated" {
				t.Fatalf("expected admin_request_status_updated event, got %+v", event)
			}
			if event.properties["outcome"] != "success" {
				t.Errorf("expected success outcome, got %v", event.properties["outcome"])
			}
			if event.properties["from_status"] != string(from) {
				t.Errorf("expected from_status %q, got %v", from, event.properties["from_status"])
			}
			// The route no longer names a mentor, so the property comes from
			// the request row.
			if event.properties["target_mentor_id"] != "mentor-1" {
				t.Errorf("expected target_mentor_id from the request row, got %v", event.properties["target_mentor_id"])
			}
		})
	}
}

func TestAdminRequestsService_UpdateRequestStatus_InvalidStatus(t *testing.T) {
	repo := &adminRequestsMockRepo{request: requestOf(models.StatusPending)}
	svc := services.NewAdminRequestsService(repo, &capturingTracker{})

	_, err := svc.UpdateRequestStatus(context.Background(), adminSession(models.ModeratorRoleAdmin), adminTestRequestID, models.RequestStatus("archived"), "")
	if err == nil {
		t.Fatal("expected error for unknown status, got nil")
	}
	if repo.updateCalled {
		t.Error("UpdateStatus must not be called for an unknown status")
	}
}

func TestAdminRequestsService_UpdateRequestStatus_NoChangeSkipsWrite(t *testing.T) {
	repo := &adminRequestsMockRepo{request: requestOf(models.StatusDone)}
	tracker := &capturingTracker{}
	svc := services.NewAdminRequestsService(repo, tracker)

	if _, err := svc.UpdateRequestStatus(context.Background(), adminSession(models.ModeratorRoleAdmin), adminTestRequestID, models.StatusDone, ""); err != nil {
		t.Fatalf("UpdateRequestStatus() error = %v", err)
	}
	if repo.updateCalled {
		t.Error("UpdateStatus must not be called when the status is unchanged")
	}
	if event := tracker.last(); event == nil || event.properties["outcome"] != "no_change" {
		t.Errorf("expected no_change outcome, got %+v", event)
	}
}

func TestAdminRequestsService_UpdateRequestStatus_UnknownRequestIsNotFound(t *testing.T) {
	repo := &adminRequestsMockRepo{getErr: pgx.ErrNoRows}
	tracker := &capturingTracker{}
	svc := services.NewAdminRequestsService(repo, tracker)

	_, err := svc.UpdateRequestStatus(context.Background(), adminSession(models.ModeratorRoleAdmin), adminTestRequestID, models.StatusDone, "")
	if !errors.Is(err, services.ErrRequestNotFound) {
		t.Fatalf("expected ErrRequestNotFound, got %v", err)
	}
	if repo.updateCalled {
		t.Error("UpdateStatus must not be called for an unknown request")
	}
	if event := tracker.last(); event == nil || event.properties["outcome"] != "request_not_found_or_forbidden" {
		t.Errorf("expected request_not_found_or_forbidden outcome, got %+v", event)
	}
}

func TestAdminRequestsService_ModeratorRoleForbidden(t *testing.T) {
	repo := &adminRequestsMockRepo{request: requestOf(models.StatusPending), list: []*models.AdminClientRequest{requestOf(models.StatusPending)}}
	svc := services.NewAdminRequestsService(repo, &capturingTracker{})
	session := adminSession(models.ModeratorRoleModerator)
	ctx := context.Background()

	if _, err := svc.ListRequests(ctx, session, validListFilter()); !errors.Is(err, services.ErrAdminForbiddenAction) {
		t.Errorf("ListRequests: expected ErrAdminForbiddenAction, got %v", err)
	}
	if _, err := svc.GetRequest(ctx, session, adminTestRequestID); !errors.Is(err, services.ErrAdminForbiddenAction) {
		t.Errorf("GetRequest: expected ErrAdminForbiddenAction, got %v", err)
	}
	if _, err := svc.UpdateRequestStatus(ctx, session, adminTestRequestID, models.StatusDone, ""); !errors.Is(err, services.ErrAdminForbiddenAction) {
		t.Errorf("UpdateRequestStatus: expected ErrAdminForbiddenAction, got %v", err)
	}
	if repo.listFilter != nil || repo.getByIDCalled != 0 || repo.updateCalled {
		t.Error("a moderator must not reach the repository at all")
	}
}

func TestAdminRequestsService_ListRequests_PassesFilterThrough(t *testing.T) {
	repo := &adminRequestsMockRepo{
		list:      []*models.AdminClientRequest{requestOf(models.StatusDeclined)},
		listTotal: 41,
	}
	svc := services.NewAdminRequestsService(repo, &capturingTracker{})
	filter := models.AdminRequestListFilter{
		Status:      models.StatusDeclined,
		Mentor:      "ada",
		MenteeEmail: "mentee@",
		Page:        2,
		PageSize:    20,
	}

	response, err := svc.ListRequests(context.Background(), adminSession(models.ModeratorRoleAdmin), filter)
	if err != nil {
		t.Fatalf("ListRequests() error = %v", err)
	}
	if repo.listFilter == nil || *repo.listFilter != filter {
		t.Errorf("repository got filter %+v, want %+v", repo.listFilter, filter)
	}
	if response.Total != 41 || response.Page != 2 || response.PageSize != 20 || len(response.Requests) != 1 {
		t.Errorf("unexpected response %+v", response)
	}
}

func TestAdminRequestsService_ListRequests_EmptyPageIsAnEmptySlice(t *testing.T) {
	repo := &adminRequestsMockRepo{list: []*models.AdminClientRequest{}}
	svc := services.NewAdminRequestsService(repo, &capturingTracker{})

	response, err := svc.ListRequests(context.Background(), adminSession(models.ModeratorRoleAdmin), validListFilter())
	if err != nil {
		t.Fatalf("ListRequests() error = %v", err)
	}
	// nil would serialize as "requests": null and break the client's .map.
	if response.Requests == nil {
		t.Error("Requests must be an empty slice, not nil")
	}
}

func TestAdminRequestsService_ListRequests_RejectsInvalidFilter(t *testing.T) {
	tests := []struct {
		name   string
		filter models.AdminRequestListFilter
	}{
		{"unknown status", models.AdminRequestListFilter{Status: "nope", Page: 1, PageSize: 25}},
		{"page zero", models.AdminRequestListFilter{Page: 0, PageSize: 25}},
		{"page size zero", models.AdminRequestListFilter{Page: 1, PageSize: 0}},
		{"page size above max", models.AdminRequestListFilter{Page: 1, PageSize: models.AdminRequestsMaxPageSize + 1}},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			repo := &adminRequestsMockRepo{}
			svc := services.NewAdminRequestsService(repo, &capturingTracker{})

			if _, err := svc.ListRequests(context.Background(), adminSession(models.ModeratorRoleAdmin), tt.filter); err == nil {
				t.Fatal("expected error, got nil")
			}
			if repo.listFilter != nil {
				t.Error("an invalid filter must not reach the repository")
			}
		})
	}
}

func TestAdminRequestsService_GetRequest_NotFound(t *testing.T) {
	t.Run("no row", func(t *testing.T) {
		repo := &adminRequestsMockRepo{getErr: pgx.ErrNoRows}
		svc := services.NewAdminRequestsService(repo, &capturingTracker{})

		_, err := svc.GetRequest(context.Background(), adminSession(models.ModeratorRoleAdmin), adminTestRequestID)
		if !errors.Is(err, services.ErrRequestNotFound) {
			t.Fatalf("expected ErrRequestNotFound, got %v", err)
		}
	})

	// A non-UUID can name no request, and must not reach Postgres, where the
	// uuid cast would fail as a 500.
	t.Run("non-uuid id", func(t *testing.T) {
		repo := &adminRequestsMockRepo{request: requestOf(models.StatusPending)}
		svc := services.NewAdminRequestsService(repo, &capturingTracker{})

		_, err := svc.GetRequest(context.Background(), adminSession(models.ModeratorRoleAdmin), "req-1")
		if !errors.Is(err, services.ErrRequestNotFound) {
			t.Fatalf("expected ErrRequestNotFound, got %v", err)
		}
		if repo.getByIDCalled != 0 {
			t.Error("a non-uuid id must not be looked up")
		}
	})
}

// A database failure is not "not found": reporting it as 404 would hide an
// outage behind an answer that looks like a wrong link.
func TestAdminRequestsService_GetRequest_DatabaseErrorIsNotNotFound(t *testing.T) {
	repo := &adminRequestsMockRepo{getErr: errors.New("connection refused")}
	svc := services.NewAdminRequestsService(repo, &capturingTracker{})

	_, err := svc.GetRequest(context.Background(), adminSession(models.ModeratorRoleAdmin), adminTestRequestID)
	if err == nil || errors.Is(err, services.ErrRequestNotFound) {
		t.Fatalf("expected a non-not-found error, got %v", err)
	}
}

// TestAdminRequestsService_UpdateRequestStatus_ConcurrentChange: the override is
// unrestricted about WHICH transitions an admin may make, not about acting on a
// stale view. When the mentor moved the request between the admin's read and the
// write, the compare-and-set writes nothing and the admin is told, rather than
// silently overwriting a transition nobody saw (C3).
func TestAdminRequestsService_UpdateRequestStatus_ConcurrentChange(t *testing.T) {
	repo := &adminRequestsMockRepo{request: requestOf(models.StatusPending), notApplied: true}
	tracker := &capturingTracker{}
	svc := services.NewAdminRequestsService(repo, tracker)

	updated, err := svc.UpdateRequestStatus(context.Background(), adminSession(models.ModeratorRoleAdmin), adminTestRequestID, models.StatusWorking, "")
	if !errors.Is(err, services.ErrInvalidStatusTransition) {
		t.Fatalf("UpdateRequestStatus() error = %v, want ErrInvalidStatusTransition", err)
	}
	if updated != nil {
		t.Errorf("UpdateRequestStatus() request = %+v, want nil", updated)
	}
	if repo.updatedFrom != models.StatusPending {
		t.Errorf("expected status passed to the write = %q, want pending", repo.updatedFrom)
	}
	if event := tracker.last(); event == nil || event.properties["outcome"] != "concurrent_change" {
		t.Errorf("tracked outcome = %v, want concurrent_change", event)
	}
}

// The admin's page showed 'done', but the row is 'pending' by the time they
// submit: the override must refuse without writing, even though the transition
// itself would be allowed.
func TestAdminRequestsService_UpdateRequestStatus_StaleExpectedStatusIsRefused(t *testing.T) {
	repo := &adminRequestsMockRepo{request: requestOf(models.StatusPending)}
	tracker := &capturingTracker{}
	svc := services.NewAdminRequestsService(repo, tracker)

	updated, err := svc.UpdateRequestStatus(context.Background(), adminSession(models.ModeratorRoleAdmin),
		adminTestRequestID, models.StatusWorking, models.StatusDone)
	if !errors.Is(err, services.ErrInvalidStatusTransition) {
		t.Fatalf("UpdateRequestStatus() error = %v, want ErrInvalidStatusTransition", err)
	}
	if updated != nil || repo.updateCalled {
		t.Errorf("stale view wrote anyway: updated=%+v updateCalled=%v", updated, repo.updateCalled)
	}
	if event := tracker.last(); event == nil || event.properties["outcome"] != "concurrent_change" {
		t.Errorf("tracked outcome = %v, want concurrent_change", event)
	}
}

// A stale view that happens to name the target status is still stale: it must
// not be answered as a successful no-op.
func TestAdminRequestsService_UpdateRequestStatus_StaleExpectedStatusBeatsNoChange(t *testing.T) {
	repo := &adminRequestsMockRepo{request: requestOf(models.StatusPending)}
	svc := services.NewAdminRequestsService(repo, &capturingTracker{})

	_, err := svc.UpdateRequestStatus(context.Background(), adminSession(models.ModeratorRoleAdmin),
		adminTestRequestID, models.StatusPending, models.StatusDone)
	if !errors.Is(err, services.ErrInvalidStatusTransition) {
		t.Fatalf("UpdateRequestStatus() error = %v, want ErrInvalidStatusTransition", err)
	}
}

func TestAdminRequestsService_UpdateRequestStatus_ExpectedStatusDrivesTheCAS(t *testing.T) {
	repo := &adminRequestsMockRepo{request: requestOf(models.StatusDone)}
	svc := services.NewAdminRequestsService(repo, &capturingTracker{})

	updated, err := svc.UpdateRequestStatus(context.Background(), adminSession(models.ModeratorRoleAdmin),
		adminTestRequestID, models.StatusPending, models.StatusDone)
	if err != nil {
		t.Fatalf("UpdateRequestStatus() error = %v", err)
	}
	if repo.updatedFrom != models.StatusDone || updated.Status != models.StatusPending {
		t.Errorf("CAS expected = %q, result = %q; want done -> pending", repo.updatedFrom, updated.Status)
	}
}

func TestAdminRequestsService_UpdateRequestStatus_InvalidExpectedStatus(t *testing.T) {
	repo := &adminRequestsMockRepo{request: requestOf(models.StatusDone)}
	svc := services.NewAdminRequestsService(repo, &capturingTracker{})

	_, err := svc.UpdateRequestStatus(context.Background(), adminSession(models.ModeratorRoleAdmin),
		adminTestRequestID, models.StatusPending, models.RequestStatus("archived"))
	if err == nil || repo.updateCalled {
		t.Fatalf("UpdateRequestStatus() err = %v, updateCalled = %v; want a refusal without a write", err, repo.updateCalled)
	}
}

// The row vanishing between the write and the re-read is a not-found, not a 500.
func TestAdminRequestsService_UpdateRequestStatus_ReReadNoRowsIsNotFound(t *testing.T) {
	repo := &adminRequestsMockRepo{request: requestOf(models.StatusDone), reReadErr: pgx.ErrNoRows}
	svc := services.NewAdminRequestsService(repo, &capturingTracker{})

	_, err := svc.UpdateRequestStatus(context.Background(), adminSession(models.ModeratorRoleAdmin),
		adminTestRequestID, models.StatusPending, "")
	if !errors.Is(err, services.ErrRequestNotFound) {
		t.Fatalf("UpdateRequestStatus() error = %v, want ErrRequestNotFound", err)
	}
}

func TestAdminRequestsService_UpdateRequestStatus_ReReadFailureIsAnError(t *testing.T) {
	repo := &adminRequestsMockRepo{request: requestOf(models.StatusDone), reReadErr: errors.New("connection refused")}
	svc := services.NewAdminRequestsService(repo, &capturingTracker{})

	updated, err := svc.UpdateRequestStatus(context.Background(), adminSession(models.ModeratorRoleAdmin),
		adminTestRequestID, models.StatusPending, "")
	if err == nil || errors.Is(err, services.ErrRequestNotFound) || updated != nil {
		t.Fatalf("UpdateRequestStatus() = (%v, %v), want a non-not-found error", updated, err)
	}
}
