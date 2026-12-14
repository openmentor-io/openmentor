package services

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"

	"github.com/openmentor-io/openmentor/api/internal/models"
	"github.com/openmentor-io/openmentor/api/internal/repository"
	"github.com/openmentor-io/openmentor/api/pkg/analytics"
	"github.com/openmentor-io/openmentor/api/pkg/logger"
	"github.com/openmentor-io/openmentor/api/pkg/redact"
	"go.uber.org/zap"
)

// AdminRequestsRepository is the client-request repository surface the admin
// moderation service needs. *repository.ClientRequestRepository satisfies it;
// tests substitute a fake.
type AdminRequestsRepository interface {
	ListForAdmin(ctx context.Context, filter models.AdminRequestListFilter) ([]*models.AdminClientRequest, int, error)
	GetByIDForAdmin(ctx context.Context, id string) (*models.AdminClientRequest, error)
	UpdateStatus(ctx context.Context, id string, expected, status models.RequestStatus) (applied bool, err error)
}

var _ AdminRequestsRepository = (*repository.ClientRequestRepository)(nil)

// AdminRequestsService gives admins read access to every mentee request plus an
// unrestricted status override (D92).
//
// Deliberate differences from MentorRequestsService (the mentor's own inbox):
//   - the workflow graph (CanTransitionTo) is NOT enforced — an admin fixes
//     mistakes, which means moving a request BACK out of a terminal status
//     ('done'/'declined'/'unavailable') is the whole point of this endpoint;
//   - no mentee-facing email is triggered. The mentor flow notifies the mentee
//     when a request finishes; a corrective back-office edit must not re-send
//     that mail, so admin overrides stay silent and only touch the row.
type AdminRequestsService struct {
	requestRepo AdminRequestsRepository
	tracker     analytics.Tracker
}

func NewAdminRequestsService(
	requestRepo AdminRequestsRepository,
	tracker analytics.Tracker,
) *AdminRequestsService {

	if tracker == nil {
		tracker = analytics.NoopTracker{}
	}

	return &AdminRequestsService{
		requestRepo: requestRepo,
		tracker:     tracker,
	}
}

// ListRequests returns one page of every request on the platform, filtered.
// Admin role only — moderators are scoped to the pending-profile queue and have
// no business reading mentee correspondence.
func (s *AdminRequestsService) ListRequests(
	ctx context.Context,
	session *models.AdminSession,
	filter models.AdminRequestListFilter,
) (*models.AdminRequestsListResponse, error) {

	if session.Role != models.ModeratorRoleAdmin {
		return nil, ErrAdminForbiddenAction
	}
	if filter.Status != "" && !filter.Status.IsValid() {
		return nil, fmt.Errorf("unsupported status filter: %s", filter.Status)
	}
	if filter.Page < 1 || filter.PageSize < 1 || filter.PageSize > models.AdminRequestsMaxPageSize {
		return nil, fmt.Errorf("unsupported page %d / page size %d", filter.Page, filter.PageSize)
	}

	requests, total, err := s.requestRepo.ListForAdmin(ctx, filter)
	if err != nil {
		// Filter values are admin-typed text that may be an email or a name,
		// so only whether each was set is logged.
		logger.Error("Failed to list requests for admin",
			zap.Bool("status_filter", filter.Status != ""),
			zap.Bool("mentor_filter", filter.Mentor != ""),
			zap.Bool("mentee_email_filter", filter.MenteeEmail != ""),
			zap.Int("page", filter.Page),
			logger.RedactedError(err))
		return nil, err
	}

	items := make([]models.AdminClientRequest, 0, len(requests))
	for _, request := range requests {
		items = append(items, *request)
	}

	return &models.AdminRequestsListResponse{
		Requests: items,
		Total:    total,
		Page:     filter.Page,
		PageSize: filter.PageSize,
	}, nil
}

// GetRequest returns a single request with its mentor.
func (s *AdminRequestsService) GetRequest(
	ctx context.Context,
	session *models.AdminSession,
	requestID string,
) (*models.AdminClientRequest, error) {

	if session.Role != models.ModeratorRoleAdmin {
		return nil, ErrAdminForbiddenAction
	}
	// A non-UUID can name no request; refusing it here keeps Postgres's cast
	// error from surfacing as a 500.
	if !redact.IsUUID(requestID) {
		return nil, ErrRequestNotFound
	}

	request, err := s.requestRepo.GetByIDForAdmin(ctx, requestID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrRequestNotFound
	}
	if err != nil {
		logger.Error("Admin request lookup failed",
			zap.String("request_ref", redact.ID(requestID)),
			logger.RedactedError(err))
		return nil, fmt.Errorf("failed to load request: %w", err)
	}

	return request, nil
}

// UpdateRequestStatus sets a request to any valid status, including out of a
// terminal one. See the type comment for why the mentor-side transition graph
// and the mentee notification are both skipped here.
//
// expectedStatus is the status the admin's page displayed; empty means the
// caller did not say, and the status read here is used instead.
func (s *AdminRequestsService) UpdateRequestStatus(
	ctx context.Context,
	session *models.AdminSession,
	requestID string,
	newStatus, expectedStatus models.RequestStatus,
) (*models.AdminClientRequest, error) {

	var mentorID string
	track := func(fromStatus models.RequestStatus, outcome string) {
		s.tracker.Track(ctx, analytics.EventAdminRequestStatusUpdated, analytics.ModeratorDistinctID(session.ModeratorID), map[string]interface{}{
			"moderator_id":     session.ModeratorID,
			"moderator_role":   string(session.Role),
			"target_mentor_id": mentorID,
			"from_status":      string(fromStatus),
			"to_status":        string(newStatus),
			"outcome":          outcome,
		})
	}

	if !newStatus.IsValid() {
		track("", "invalid_status")
		return nil, fmt.Errorf("unsupported status: %s", newStatus)
	}
	if expectedStatus != "" && !expectedStatus.IsValid() {
		track("", "invalid_status")
		return nil, fmt.Errorf("unsupported expected status: %s", expectedStatus)
	}

	request, err := s.GetRequest(ctx, session, requestID)
	if err != nil {
		track("", "request_not_found_or_forbidden")
		return nil, err
	}
	mentorID = request.MentorID

	oldStatus := request.Status
	if expectedStatus == "" {
		expectedStatus = oldStatus
	}
	// An override is unrestricted about WHICH transitions it may make, not about
	// acting on a stale view: if the request moved after the admin's page loaded,
	// the answer is to reload, not to overwrite a transition they never saw.
	if expectedStatus != oldStatus {
		track(oldStatus, "concurrent_change")
		logger.Warn("Admin status override refused: the request moved since the admin loaded it",
			zap.String("request_ref", redact.ID(requestID)),
			zap.String("expected_status", string(expectedStatus)),
			zap.String("current_status", string(oldStatus)),
			zap.String("to_status", string(newStatus)))
		return nil, fmt.Errorf("%w: request is no longer '%s'", ErrInvalidStatusTransition, expectedStatus)
	}
	if oldStatus == newStatus {
		track(oldStatus, "no_change")
		return request, nil
	}

	// Compare-and-set against the status the admin saw, which closes the window
	// between the read above and this write too.
	applied, err := s.requestRepo.UpdateStatus(ctx, requestID, expectedStatus, newStatus)
	if err != nil {
		track(oldStatus, "update_failed")
		logger.Error("Failed to update request status as admin",
			zap.String("request_ref", redact.ID(requestID)),
			logger.RedactedError(err))
		return nil, fmt.Errorf("failed to update status: %w", err)
	}
	if !applied {
		track(oldStatus, "concurrent_change")
		logger.Warn("Admin status override did not apply: the request had already moved",
			zap.String("request_ref", redact.ID(requestID)),
			zap.String("expected_status", string(oldStatus)),
			zap.String("to_status", string(newStatus)))
		return nil, fmt.Errorf("%w: request is no longer '%s'", ErrInvalidStatusTransition, oldStatus)
	}

	track(oldStatus, "success")
	logger.Info("Request status updated by admin",
		zap.String("request_ref", redact.ID(requestID)),
		zap.String("moderator_id", session.ModeratorID),
		zap.String("from_status", string(oldStatus)),
		zap.String("to_status", string(newStatus)))

	updated, err := s.requestRepo.GetByIDForAdmin(ctx, requestID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrRequestNotFound
	}
	if err != nil {
		logger.Error("Failed to re-read request after admin status update",
			zap.String("request_ref", redact.ID(requestID)),
			logger.RedactedError(err))
		return nil, fmt.Errorf("failed to load updated request: %w", err)
	}
	return updated, nil
}
