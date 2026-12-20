package xiangwanapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/resource"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

type publicWorkPaginationReader struct {
	calls int
	page  int
	size  int
}

func (r *publicWorkPaginationReader) ListPublicWorkActivities(_ context.Context, page, size int) (resource.PublicWorkActivityPage, error) {
	r.calls++
	r.page, r.size = page, size
	return resource.PublicWorkActivityPage{Items: []resource.PublicWorkActivity{}, Page: page, PageSize: size}, nil
}
func (r *publicWorkPaginationReader) ListPublicWorks(_ context.Context, query resource.WorkQuery) (resource.PublicWorkPage, error) {
	r.calls++
	r.page, r.size = query.Page, query.PageSize
	return resource.PublicWorkPage{Items: []resource.PublicWork{}, Page: query.Page, PageSize: query.PageSize}, nil
}
func (*publicWorkPaginationReader) ReadPublicWork(context.Context, uuid.UUID) (resource.PublicWork, resource.PublicReviewDetail, error) {
	return resource.PublicWork{}, resource.PublicReviewDetail{}, resource.ErrPublicReviewTargetUnavailable
}

func TestPublicWorkPaginationDefaultsAndInvalidFilters(t *testing.T) {
	t.Parallel()
	for _, route := range []string{"/work-activities", "/works"} {
		for _, tc := range []struct {
			query      string
			status     int
			page, size int
		}{
			{"", http.StatusOK, 1, 20},
			{"?page=2", http.StatusOK, 2, 20},
			{"?page_size=10", http.StatusOK, 1, 10},
			{"?page=1000000&page_size=50", http.StatusOK, 1000000, 50},
			{"?page=0", http.StatusBadRequest, 0, 0},
			{"?page=-1", http.StatusBadRequest, 0, 0},
			{"?page=1000001", http.StatusBadRequest, 0, 0},
			{"?page_size=0", http.StatusBadRequest, 0, 0},
			{"?page_size=51", http.StatusBadRequest, 0, 0},
			{"?page=oops", http.StatusBadRequest, 0, 0},
			{"?unknown=1", http.StatusBadRequest, 0, 0},
		} {
			t.Run(route+tc.query, func(t *testing.T) {
				reader := &publicWorkPaginationReader{}
				router := gin.New()
				NewPublicWorksHandler(reader).RegisterRoutes(router.Group("/api/v1/xiangwan"))
				recorder := httptest.NewRecorder()
				router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/api/v1/xiangwan"+route+tc.query, nil))
				if recorder.Code != tc.status {
					t.Fatalf("status=%d, body=%s", recorder.Code, recorder.Body.String())
				}
				if tc.status != http.StatusOK {
					if reader.calls != 0 {
						t.Fatal("invalid request reached the work reader")
					}
					return
				}
				var body struct {
					Code int `json:"code"`
					Data struct {
						Page     int `json:"page"`
						PageSize int `json:"page_size"`
					} `json:"data"`
				}
				if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil || body.Code != 0 || body.Data.Page != tc.page || body.Data.PageSize != tc.size || reader.calls != 1 || reader.page != tc.page || reader.size != tc.size {
					t.Fatalf("wrong normalized pagination: %s (%v)", recorder.Body.String(), err)
				}
			})
		}
	}
	reader := &publicWorkPaginationReader{}
	router := gin.New()
	NewPublicWorksHandler(reader).RegisterRoutes(router.Group("/api/v1/xiangwan"))
	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/api/v1/xiangwan/works?kind=unsupported", nil))
	if recorder.Code != http.StatusBadRequest || reader.calls != 0 {
		t.Fatalf("invalid kind became an internal error: %d %s", recorder.Code, recorder.Body.String())
	}
}
