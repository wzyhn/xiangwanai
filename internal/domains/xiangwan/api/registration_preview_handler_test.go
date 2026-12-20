package xiangwanapi

import (
	bookingpg "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/booking/postgres"
	"context"
	"errors"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"net/http/httptest"
	"strings"
	"testing"
)

type previewStub struct {
	owner, session uuid.UUID
	calls          int
	err            error
}

func (s *previewStub) Preview(_ context.Context, owner, session uuid.UUID, r bookingpg.RegistrationPreviewRequest) (bookingpg.RegistrationPreview, error) {
	s.owner = owner
	s.session = session
	s.calls++
	return bookingpg.RegistrationPreview{SessionID: session}, s.err
}
func TestRegistrationPreviewStrictAndOwned(t *testing.T) {
	owner, session := uuid.New(), uuid.New()
	body := `{"instance_publication_version":1,"price_cents":0,"questionnaire_version_id":null,"privacy_policy_version":"privacy-v1","contact_policy_version":"contact-v1"}`
	for _, tc := range []struct {
		name, body    string
		err           error
		status, calls int
	}{
		{"valid", body, nil, 200, 1},
		{"missing-price", strings.Replace(body, `"price_cents":0,`, "", 1), nil, 400, 0},
		{"missing-questionnaire", strings.Replace(body, `"questionnaire_version_id":null,`, "", 1), nil, 400, 0},
		{"forged-owner", strings.TrimSuffix(body, "}") + `,"principal_id":"` + uuid.NewString() + `"}`, nil, 400, 0},
		{"stale", body, bookingpg.ErrRegistrationPreviewConflict, 409, 1},
		{"coupon unavailable", strings.TrimSuffix(body, "}") + `,"coupon_id":"` + uuid.NewString() + `"}`, bookingpg.ErrRegistrationPreviewCouponUnavailable, 409, 1},
		{"internal", body, errors.New("private database diagnostic"), 500, 1},
		{"trailing", body + `{}`, nil, 400, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			stub := &previewStub{err: tc.err}
			router := gin.New()
			h := NewRegistrationPreviewHandler(stub, func(*gin.Context) (uuid.UUID, error) { return owner, nil })
			h.RegisterRoutes(router.Group(""))
			req := httptest.NewRequest("POST", "/me/registration-preview/"+session.String(), strings.NewReader(tc.body))
			req.Header.Set("Content-Type", "application/json")
			response := httptest.NewRecorder()
			router.ServeHTTP(response, req)
			if response.Code != tc.status || stub.calls != tc.calls {
				t.Fatalf("status=%d calls=%d", response.Code, stub.calls)
			}
			if stub.calls > 0 && (stub.owner != owner || stub.session != session) {
				t.Fatal("untrusted identity")
			}
			if got := strings.Contains(response.Body.String(), "registration_coupon_unavailable"); got != (tc.name == "coupon unavailable") {
				t.Fatalf("unexpected coupon conflict marker: %s", response.Body)
			}
			if strings.Contains(response.Body.String(), "private database") || response.Header().Get("Cache-Control") != "private, no-store" {
				t.Fatal("sensitive preview response")
			}
		})
	}
}
