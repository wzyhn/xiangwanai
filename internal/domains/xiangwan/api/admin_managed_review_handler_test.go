package xiangwanapi

import (
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/resource"
	"context"
	"github.com/google/uuid"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type stubManagedReviews struct {
	stubReviewResourceWriter
	calls *int
	write *resource.ManagedReviewCommand
	read  *resource.ReviewResourceListCommand
}

func (s stubManagedReviews) ReadManagedReview(_ context.Context, c resource.ReviewResourceListCommand) (resource.ManagedReviewState, error) {
	*s.calls++
	*s.read = c
	return resource.ManagedReviewState{}, nil
}
func (s stubManagedReviews) WriteManagedReview(_ context.Context, c resource.ManagedReviewCommand) (resource.ManagedReviewState, error) {
	*s.calls++
	*s.write = c
	return resource.ManagedReviewState{Version: 1, Blocks: c.Blocks}, nil
}
func (s stubManagedReviews) ListReviewCandidates(context.Context, resource.ReviewResourceListCommand, uuid.UUID) ([]resource.ReviewCandidate, error) {
	*s.calls++
	return []resource.ReviewCandidate{}, nil
}
func (s stubManagedReviews) ReadReviewSelection(context.Context, resource.ReviewResourceListCommand) (resource.ReviewSelection, error) {
	*s.calls++
	return resource.ReviewSelection{}, nil
}
func (s stubManagedReviews) SaveReviewSelection(context.Context, resource.ReviewResourceListCommand, uuid.UUID, int64, *uuid.UUID) (resource.ReviewSelection, error) {
	*s.calls++
	return resource.ReviewSelection{Version: 1}, nil
}
func TestManagedReviewRoutesStrictIntent(t *testing.T) {
	principal := xiangwanAdminPrincipalForTest()
	id := uuid.New()
	calls := 0
	captured := resource.ManagedReviewCommand{}
	capturedRead := resource.ReviewResourceListCommand{}
	writer := stubManagedReviews{calls: &calls, write: &captured, read: &capturedRead}
	token := strings.Repeat("a", 64)
	for _, test := range []struct {
		method, suffix, body string
		status               int
	}{
		{"PUT", "/review-materials", `{"expected_version":0,"expected_target_version":7,"title":"回顾","blocks":[{"type":"text","text":"正文"}]}`, 200},
		{"POST", "/review-materials/publish", `{"expected_version":1,"expected_target_version":7}`, 200},
		{"GET", "/review-materials?preview=publication", "", 200},
		{"GET", "/review-materials?preview=other", "", 400},
		{"GET", "/review-materials?preview=", "", 400},
		{"POST", "/review-materials/publish", `{"expected_version":1,"expected_target_version":7,"expected_preview_token":"` + token + `"}`, 200},
		{"POST", "/review-materials/publish", `{"expected_version":1,"expected_target_version":7,"expected_preview_token":null}`, 400},
		{"POST", "/review-materials/unpublish", `{"expected_version":2,"expected_target_version":7,"expected_preview_token":"` + token + `"}`, 400},
		{"POST", "/review-materials/unpublish", `{"expected_version":2,"expected_target_version":7}`, 200},
		{"PUT", "/previous-review", `{"expected_version":0,"selected_instance_id":null}`, 200},
		{"PUT", "/previous-review", `{"expected_version":0}`, 400},
		{"PUT", "/previous-review", `{"expected_version":0,"selected_instance_id":"bad"}`, 400},
		{"POST", "/review-materials/publish", `{"expected_version":1,"expected_target_version":7,"blocks":[]}`, 400},
		{"PUT", "/review-materials", `{"expected_version":0,"expected_target_version":7,"title":"回顾","blocks":[{"type":"text","text":"正文","danger":true}]}`, 400},
	} {
		t.Run(test.suffix+test.body, func(t *testing.T) {
			before := calls
			req := httptest.NewRequest(test.method, "/api/v1/xiangwan/admin/instances/"+id.String()+test.suffix, strings.NewReader(test.body))
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Idempotency-Key", uuid.NewString())
			req.Header.Set("X-Request-ID", "managed-route-test")
			rec := serveAdminReviewWriter(stubAdminCatalog{}, writer, &principal, req)
			if rec.Code != test.status {
				t.Fatalf("HTTP %d %s", rec.Code, rec.Body.String())
			}
			if test.status == 400 && calls != before {
				t.Fatal("invalid body reached workflow")
			}
			if test.suffix == "/review-materials?preview=publication" && (!capturedRead.WithPublicationPreview || capturedRead.ActorID != principal.PrincipalID || capturedRead.InstanceID != id) {
				t.Fatal("lost preview or authenticated read identity")
			}
			if test.suffix == "/review-materials/publish" && test.status == http.StatusOK {
				expected := ""
				if strings.Contains(test.body, token) {
					expected = token
				}
				if captured.ExpectedPreviewToken != expected {
					t.Fatal("lost publication token")
				}
			}
			if test.status == http.StatusOK && test.suffix == "/review-materials" && (captured.ActorID != principal.PrincipalID || captured.IdentityLinkID != principal.IdentityLinkID || captured.InstanceID != id || captured.Action != "save") {
				t.Fatal("lost trusted identity")
			}
		})
	}
}
