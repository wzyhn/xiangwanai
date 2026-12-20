package xiangwanapi

import (
	admin "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	"context"
	"github.com/google/uuid"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type scopedAdminStub struct {
	admin.Catalog
	captured admin.ConfigureQuestionnaireCommand
	writes   int
}

func (s *scopedAdminStub) GetQuestionnaireSettings(context.Context, admin.Principal, uuid.UUID) (admin.QuestionnaireSettings, error) {
	return admin.QuestionnaireSettings{Scope: "instance"}, nil
}
func (s *scopedAdminStub) GetSeriesQuestionnaireDefaults(context.Context, admin.Principal, uuid.UUID) (admin.QuestionnaireSettings, error) {
	return admin.QuestionnaireSettings{Scope: "series"}, nil
}
func (s *scopedAdminStub) ConfigureQuestionnaire(_ context.Context, c admin.ConfigureQuestionnaireCommand) (admin.QuestionnaireSettings, error) {
	s.captured = c
	s.writes++
	return admin.QuestionnaireSettings{Scope: c.Configuration.Scope, Version: 1}, nil
}
func TestAdminScopedQuestionnaireUsesTrustedIdentityAndExplicitEnabled(t *testing.T) {
	principal := xiangwanAdminPrincipalForTest()
	id, operation := uuid.New(), uuid.New()
	body := `{"expected_version":0,"expected_series_version":0,"enabled":false,"scope":"instance","privacy_purpose":"","privacy_policy_version":"","fields":[]}`
	for _, tc := range []struct {
		name, body     string
		status, writes int
	}{{"off", body, 200, 1}, {"missing-enabled", strings.Replace(body, `"enabled":false,`, "", 1), 400, 0}, {"untrusted-actor", strings.TrimSuffix(body, "}") + `,"actor_id":"` + uuid.NewString() + `"}`, 400, 0}} {
		t.Run(tc.name, func(t *testing.T) {
			stub := &scopedAdminStub{}
			req := httptest.NewRequest(http.MethodPut, "/api/v1/xiangwan/admin/instances/"+id.String()+"/questionnaire-settings", strings.NewReader(tc.body))
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Idempotency-Key", operation.String())
			r := serveAdminCatalog(stub, &principal, req)
			if r.Code != tc.status || stub.writes != tc.writes {
				t.Fatalf("status/writes=%d/%d body=%s", r.Code, stub.writes, r.Body.String())
			}
			if stub.writes > 0 && (stub.captured.ActorID != principal.PrincipalID || stub.captured.IdentityLinkID != principal.IdentityLinkID || stub.captured.InstanceID != id || stub.captured.OperationID != operation) {
				t.Fatal("untrusted command identity")
			}
		})
	}
}
