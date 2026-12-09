package handlers_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/openmentor-io/openmentor/api/internal/handlers"
	"github.com/openmentor-io/openmentor/api/internal/middleware"
	"github.com/openmentor-io/openmentor/api/internal/models"
	"github.com/openmentor-io/openmentor/api/internal/services"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// stubAdminRequestsService records what the handler passed through so the
// routing/binding layer can be asserted without a database.
type stubAdminRequestsService struct {
	listCalled   bool
	gotFilter    models.AdminRequestListFilter
	gotRequestID string
	gotStatus    models.RequestStatus
	gotExpected  models.RequestStatus
	updateCalled bool
	err          error
}

func (s *stubAdminRequestsService) ListRequests(ctx context.Context, session *models.AdminSession, filter models.AdminRequestListFilter) (*models.AdminRequestsListResponse, error) {
	s.listCalled = true
	s.gotFilter = filter
	if s.err != nil {
		return nil, s.err
	}
	return &models.AdminRequestsListResponse{
		Requests: []models.AdminClientRequest{
			{
				MentorClientRequest: models.MentorClientRequest{ID: "req-1", MentorID: "mentor-1", Status: models.StatusPending},
				Mentor:              &models.AdminRequestMentor{ID: "mentor-1", Name: "Ada", Email: "ada@example.test", Slug: "ada"},
			},
			{MentorClientRequest: models.MentorClientRequest{ID: "req-2", Status: models.StatusDone}},
		},
		Total:    2,
		Page:     filter.Page,
		PageSize: filter.PageSize,
	}, nil
}

func (s *stubAdminRequestsService) GetRequest(ctx context.Context, session *models.AdminSession, requestID string) (*models.AdminClientRequest, error) {
	s.gotRequestID = requestID
	if s.err != nil {
		return nil, s.err
	}
	return &models.AdminClientRequest{MentorClientRequest: models.MentorClientRequest{ID: requestID, Status: models.StatusDone}}, nil
}

func (s *stubAdminRequestsService) UpdateRequestStatus(ctx context.Context, session *models.AdminSession, requestID string, newStatus, expectedStatus models.RequestStatus) (*models.AdminClientRequest, error) {
	s.updateCalled = true
	s.gotRequestID = requestID
	s.gotStatus = newStatus
	s.gotExpected = expectedStatus
	if s.err != nil {
		return nil, s.err
	}
	return &models.AdminClientRequest{MentorClientRequest: models.MentorClientRequest{ID: requestID, Status: newStatus}}, nil
}

var _ services.AdminRequestsServiceInterface = (*stubAdminRequestsService)(nil)

// newAdminRequestsRouter mirrors the route shapes registered in cmd/api. Gin
// panics at registration time on a conflicting route tree, so building this
// router is itself the assertion that /requests nests cleanly next to the
// /mentors/:id/* routes.
func newAdminRequestsRouter(service services.AdminRequestsServiceInterface, withSession bool) *gin.Engine {
	return newAdminRequestsRouterWithRole(service, withSession, models.ModeratorRoleAdmin)
}

func newAdminRequestsRouterWithRole(
	service services.AdminRequestsServiceInterface,
	withSession bool,
	role models.ModeratorRole,
) *gin.Engine {

	gin.SetMode(gin.TestMode)
	router := gin.New()
	handler := handlers.NewAdminRequestsHandler(service)

	admin := router.Group("/api/v1/admin")
	if withSession {
		admin.Use(func(c *gin.Context) {
			c.Set(middleware.AdminSessionContextKey, &models.AdminSession{
				ModeratorID: "mod-1",
				Role:        role,
			})
			c.Next()
		})
	}
	admin.GET("/mentors/:id", func(c *gin.Context) { c.Status(http.StatusOK) })
	admin.GET("/requests", handler.ListRequests)
	admin.GET("/requests/:requestId", handler.GetRequest)
	admin.POST("/requests/:requestId/status", handler.UpdateRequestStatus)

	return router
}

func serve(router *gin.Engine, method, url string, body []byte) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	var req *http.Request
	if body == nil {
		req = httptest.NewRequest(method, url, http.NoBody)
	} else {
		req = httptest.NewRequest(method, url, bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
	}
	router.ServeHTTP(w, req)
	return w
}

func TestAdminRequestsHandler_ListDefaultsAndParams(t *testing.T) {
	service := &stubAdminRequestsService{}
	router := newAdminRequestsRouter(service, true)

	w := serve(router, http.MethodGet, "/api/v1/admin/requests", nil)
	require.Equal(t, http.StatusOK, w.Code)
	assert.Equal(t, models.AdminRequestListFilter{Page: 1, PageSize: models.AdminRequestsDefaultPageSize}, service.gotFilter)

	w = serve(router, http.MethodGet,
		"/api/v1/admin/requests?page=3&pageSize=100&status=reschedule&mentor=%20Ada%20&menteeEmail=%20m%40x%20", nil)
	require.Equal(t, http.StatusOK, w.Code)
	assert.Equal(t, models.AdminRequestListFilter{
		Status:      models.StatusReschedule,
		Mentor:      "Ada",
		MenteeEmail: "m@x",
		Page:        3,
		PageSize:    100,
	}, service.gotFilter, "text filters are trimmed and passed through")
}

// TestAdminRequestsHandler_ListResponseShape pins the JSON contract the web
// client reads: the request's own fields flattened next to a mentor object that
// is null for an orphaned request.
func TestAdminRequestsHandler_ListResponseShape(t *testing.T) {
	router := newAdminRequestsRouter(&stubAdminRequestsService{}, true)

	w := serve(router, http.MethodGet, "/api/v1/admin/requests?page=2&pageSize=10", nil)
	require.Equal(t, http.StatusOK, w.Code)

	var body struct {
		Requests []map[string]json.RawMessage `json:"requests"`
		Total    int                          `json:"total"`
		Page     int                          `json:"page"`
		PageSize int                          `json:"pageSize"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
	assert.Equal(t, 2, body.Total)
	assert.Equal(t, 2, body.Page)
	assert.Equal(t, 10, body.PageSize)
	require.Len(t, body.Requests, 2)

	first := body.Requests[0]
	assert.JSONEq(t, `"req-1"`, string(first["id"]))
	assert.JSONEq(t, `"pending"`, string(first["status"]))
	assert.JSONEq(t, `"mentor-1"`, string(first["mentorId"]))
	assert.JSONEq(t, `{"id":"mentor-1","name":"Ada","email":"ada@example.test","slug":"ada"}`, string(first["mentor"]))
	assert.Equal(t, "null", string(body.Requests[1]["mentor"]))
}

func TestAdminRequestsHandler_ListRejectsBadParams(t *testing.T) {
	long := strings.Repeat("a", models.AdminRequestsMaxFilterLength+1)
	for name, query := range map[string]string{
		"page zero":             "page=0",
		"page negative":         "page=-1",
		"page not a number":     "page=two",
		"page too large":        "page=100001",
		"page size zero":        "pageSize=0",
		"page size above max":   "pageSize=101",
		"page size not number":  "pageSize=1.5",
		"unknown status":        "status=archived",
		"mentor too long":       "mentor=" + long,
		"mentee email too long": "menteeEmail=" + long,
	} {
		t.Run(name, func(t *testing.T) {
			service := &stubAdminRequestsService{}
			router := newAdminRequestsRouter(service, true)

			w := serve(router, http.MethodGet, "/api/v1/admin/requests?"+query, nil)
			assert.Equal(t, http.StatusBadRequest, w.Code)
			assert.False(t, service.listCalled, "a rejected query must not reach the service")
		})
	}
}

func TestAdminRequestsHandler_FilterAtMaxLengthIsAccepted(t *testing.T) {
	service := &stubAdminRequestsService{}
	router := newAdminRequestsRouter(service, true)

	w := serve(router, http.MethodGet, "/api/v1/admin/requests?mentor="+strings.Repeat("я", models.AdminRequestsMaxFilterLength), nil)
	assert.Equal(t, http.StatusOK, w.Code, "the limit counts characters, not bytes")
}

func TestAdminRequestsHandler_NoSessionIsUnauthorized(t *testing.T) {
	service := &stubAdminRequestsService{}
	router := newAdminRequestsRouter(service, false)

	for _, tc := range []struct{ method, url string }{
		{http.MethodGet, "/api/v1/admin/requests"},
		{http.MethodGet, "/api/v1/admin/requests/req-9"},
		{http.MethodPost, "/api/v1/admin/requests/req-9/status"},
	} {
		w := serve(router, tc.method, tc.url, []byte(`{"status":"done"}`))
		assert.Equal(t, http.StatusUnauthorized, w.Code, tc.url)
	}
}

func TestAdminRequestsHandler_GetRequestRoute(t *testing.T) {
	service := &stubAdminRequestsService{}
	router := newAdminRequestsRouter(service, true)

	w := serve(router, http.MethodGet, "/api/v1/admin/requests/req-9", nil)

	require.Equal(t, http.StatusOK, w.Code)
	assert.Equal(t, "req-9", service.gotRequestID)

	var body models.AdminClientRequestResponse
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
	assert.Equal(t, "req-9", body.Request.ID)
}

// Terminal statuses must bind here — the admin override is what un-closes a
// request that was closed by mistake.
func TestAdminRequestsHandler_UpdateStatusAcceptsEveryStatus(t *testing.T) {
	for _, status := range models.AllStatuses {
		t.Run(string(status), func(t *testing.T) {
			service := &stubAdminRequestsService{}
			router := newAdminRequestsRouter(service, true)

			payload, err := json.Marshal(map[string]string{"status": string(status)})
			require.NoError(t, err)

			w := serve(router, http.MethodPost, "/api/v1/admin/requests/req-9/status", payload)

			assert.Equal(t, http.StatusOK, w.Code)
			assert.Equal(t, "req-9", service.gotRequestID)
			assert.Equal(t, status, service.gotStatus)
		})
	}
}

func TestAdminRequestsHandler_UpdateStatusRejectsUnknownStatus(t *testing.T) {
	service := &stubAdminRequestsService{}
	router := newAdminRequestsRouter(service, true)

	w := serve(router, http.MethodPost, "/api/v1/admin/requests/req-9/status", []byte(`{"status":"archived"}`))

	assert.Equal(t, http.StatusBadRequest, w.Code)
	assert.Equal(t, models.RequestStatus(""), service.gotStatus)
}

func TestAdminRequestsHandler_ErrorMapping(t *testing.T) {
	tests := []struct {
		name       string
		err        error
		wantStatus int
	}{
		{"forbidden for moderators", services.ErrAdminForbiddenAction, http.StatusForbidden},
		{"not found", services.ErrRequestNotFound, http.StatusNotFound},
		{"lost compare-and-set", services.ErrInvalidStatusTransition, http.StatusConflict},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			for _, tc := range []struct {
				method, url string
				body        []byte
			}{
				{http.MethodGet, "/api/v1/admin/requests", nil},
				{http.MethodGet, "/api/v1/admin/requests/req-9", nil},
				{http.MethodPost, "/api/v1/admin/requests/req-9/status", []byte(`{"status":"done"}`)},
			} {
				if tt.err == services.ErrInvalidStatusTransition && tc.method != http.MethodPost {
					continue
				}
				router := newAdminRequestsRouter(&stubAdminRequestsService{err: tt.err}, true)
				w := serve(router, tc.method, tc.url, tc.body)
				assert.Equal(t, tt.wantStatus, w.Code, tc.url)
			}
		})
	}
}

// A moderator is refused before any input validation: a malformed query or body
// must not turn their 403 into a 400 that confirms the endpoint's shape.
func TestAdminRequestsHandler_ModeratorIsForbiddenBeforeValidation(t *testing.T) {
	for _, tc := range []struct {
		name, method, url string
		body              []byte
	}{
		{"list", http.MethodGet, "/api/v1/admin/requests", nil},
		{"list with bad page", http.MethodGet, "/api/v1/admin/requests?page=0", nil},
		{"list with bad status", http.MethodGet, "/api/v1/admin/requests?status=archived", nil},
		{"get", http.MethodGet, "/api/v1/admin/requests/req-9", nil},
		{"update with bad body", http.MethodPost, "/api/v1/admin/requests/req-9/status", []byte(`{"status":"archived"}`)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			service := &stubAdminRequestsService{}
			router := newAdminRequestsRouterWithRole(service, true, models.ModeratorRoleModerator)

			w := serve(router, tc.method, tc.url, tc.body)

			assert.Equal(t, http.StatusForbidden, w.Code)
			assert.False(t, service.listCalled || service.updateCalled || service.gotRequestID != "",
				"a moderator must not reach the service")
		})
	}
}

func TestAdminRequestsHandler_UpdateStatusForwardsExpectedStatus(t *testing.T) {
	service := &stubAdminRequestsService{}
	router := newAdminRequestsRouter(service, true)

	w := serve(router, http.MethodPost, "/api/v1/admin/requests/req-9/status",
		[]byte(`{"status":"pending","expectedStatus":"done"}`))

	require.Equal(t, http.StatusOK, w.Code)
	assert.Equal(t, models.StatusPending, service.gotStatus)
	assert.Equal(t, models.StatusDone, service.gotExpected)
}

func TestAdminRequestsHandler_UpdateStatusRejectsUnknownExpectedStatus(t *testing.T) {
	service := &stubAdminRequestsService{}
	router := newAdminRequestsRouter(service, true)

	w := serve(router, http.MethodPost, "/api/v1/admin/requests/req-9/status",
		[]byte(`{"status":"pending","expectedStatus":"archived"}`))

	assert.Equal(t, http.StatusBadRequest, w.Code)
	assert.False(t, service.updateCalled)
}
