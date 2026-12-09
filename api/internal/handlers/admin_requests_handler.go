package handlers

import (
	"errors"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/openmentor-io/openmentor/api/internal/middleware"
	"github.com/openmentor-io/openmentor/api/internal/models"
	"github.com/openmentor-io/openmentor/api/internal/services"
)

// AdminRequestsHandler exposes every mentee request to the admin moderation
// portal, plus the admin-only status override (D92).
type AdminRequestsHandler struct {
	service services.AdminRequestsServiceInterface
}

func NewAdminRequestsHandler(service services.AdminRequestsServiceInterface) *AdminRequestsHandler {
	return &AdminRequestsHandler{service: service}
}

// ListRequests handles
// GET /api/v1/admin/requests?page=&pageSize=&status=&mentor=&menteeEmail=
func (h *AdminRequestsHandler) ListRequests(c *gin.Context) {
	session, ok := h.adminSession(c)
	if !ok {
		return
	}

	page, ok := queryPositiveInt(c, "page", 1, maxAdminRequestsPage)
	if !ok {
		return
	}
	pageSize, ok := queryPositiveInt(c, "pageSize", models.AdminRequestsDefaultPageSize, models.AdminRequestsMaxPageSize)
	if !ok {
		return
	}

	statusFilter := models.RequestStatus(strings.TrimSpace(c.Query("status")))
	if statusFilter != "" && !statusFilter.IsValid() {
		respondError(c, http.StatusBadRequest, "Invalid status filter", errors.New("status must be one of: "+models.AllStatusesList()))
		return
	}

	mentor := strings.TrimSpace(c.Query("mentor"))
	menteeEmail := strings.TrimSpace(c.Query("menteeEmail"))
	if utf8.RuneCountInString(mentor) > models.AdminRequestsMaxFilterLength ||
		utf8.RuneCountInString(menteeEmail) > models.AdminRequestsMaxFilterLength {

		respondError(c, http.StatusBadRequest, "Filter text is too long", errors.New("filter exceeds max length"))
		return
	}

	response, err := h.service.ListRequests(c.Request.Context(), session, models.AdminRequestListFilter{
		Status:      statusFilter,
		Mentor:      mentor,
		MenteeEmail: menteeEmail,
		Page:        page,
		PageSize:    pageSize,
	})
	if err != nil {
		h.respondServiceError(c, err)
		return
	}

	c.JSON(http.StatusOK, response)
}

// GetRequest handles GET /api/v1/admin/requests/:requestId
func (h *AdminRequestsHandler) GetRequest(c *gin.Context) {
	session, ok := h.adminSession(c)
	if !ok {
		return
	}

	request, err := h.service.GetRequest(c.Request.Context(), session, c.Param("requestId"))
	if err != nil {
		h.respondServiceError(c, err)
		return
	}

	c.JSON(http.StatusOK, models.AdminClientRequestResponse{Request: request})
}

// UpdateRequestStatus handles POST /api/v1/admin/requests/:requestId/status
func (h *AdminRequestsHandler) UpdateRequestStatus(c *gin.Context) {
	session, ok := h.adminSession(c)
	if !ok {
		return
	}

	var req models.AdminUpdateStatusRequest
	if bindErr := c.ShouldBindJSON(&req); bindErr != nil {
		respondErrorWithDetails(c, http.StatusBadRequest, "Invalid request body", gin.H{
			"message": "Status must be one of: " + models.AllStatusesList(),
		}, bindErr)
		return
	}

	request, err := h.service.UpdateRequestStatus(c.Request.Context(), session, c.Param("requestId"), req.Status, req.ExpectedStatus)
	if err != nil {
		h.respondServiceError(c, err)
		return
	}

	c.JSON(http.StatusOK, models.AdminClientRequestResponse{Request: request})
}

func (h *AdminRequestsHandler) adminSession(c *gin.Context) (*models.AdminSession, bool) {
	session, err := middleware.GetAdminSession(c)
	if err != nil {
		respondError(c, http.StatusUnauthorized, "Unauthorized", err)
		return nil, false
	}
	// Before any query or body validation, so a moderator gets 403 whatever
	// they send instead of learning which inputs are well-formed.
	if session.Role != models.ModeratorRoleAdmin {
		h.respondServiceError(c, services.ErrAdminForbiddenAction)
		return nil, false
	}
	return session, true
}

// maxAdminRequestsPage keeps (page-1)*pageSize far from overflowing the
// OFFSET while staying well beyond any real page count.
const maxAdminRequestsPage = 100000

// queryPositiveInt reads an optional positive integer query param, answering
// 400 itself when it is malformed, below 1, or above maxValue.
func queryPositiveInt(c *gin.Context, name string, fallback, maxValue int) (int, bool) {
	raw := strings.TrimSpace(c.Query(name))
	if raw == "" {
		return fallback, true
	}
	value, err := strconv.Atoi(raw)
	if err != nil || value < 1 || value > maxValue {
		respondError(c, http.StatusBadRequest, "Invalid "+name, errors.New("invalid pagination param: "+name))
		return 0, false
	}
	return value, true
}

func (h *AdminRequestsHandler) respondServiceError(c *gin.Context, err error) {
	if errors.Is(err, services.ErrAdminForbiddenAction) {
		respondError(c, http.StatusForbidden, "Access denied", err)
		return
	}
	if errors.Is(err, services.ErrRequestNotFound) {
		respondError(c, http.StatusNotFound, "Request not found", err)
		return
	}
	// A lost compare-and-set: the request moved between this admin's read and
	// their write, and the service refused to overwrite a transition the admin
	// never saw. A stale view, not a server fault — 409 so the client reloads,
	// and so the expected outcome of two people acting on one request does not
	// land in the metrics as a 5xx.
	if errors.Is(err, services.ErrInvalidStatusTransition) {
		respondError(c, http.StatusConflict,
			"The request was changed by someone else — reload and try again", err)
		return
	}
	if strings.Contains(strings.ToLower(err.Error()), "unsupported") {
		respondError(c, http.StatusBadRequest, "Invalid request", err)
		return
	}

	respondError(c, http.StatusInternalServerError, "Internal server error", err)
}
