package xiangwanapi

import (
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity"
	pg "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity/postgres"
	"context"
	"errors"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type prepApplication struct {
	fakeSessionQuestionnaireApplication
	principal, session, operation, version uuid.UUID
	answers                                []activity.QuestionnaireAnswer
	writes                                 int
	err                                    error
}

func (s *prepApplication) SaveQuestionnaireAnswers(_ context.Context, p, id, op, v uuid.UUID, a []activity.QuestionnaireAnswer) error {
	s.principal = p
	s.session = id
	s.operation = op
	s.version = v
	s.answers = a
	s.writes++
	return s.err
}
func TestQuestionnairePreparationHTTPBoundary(t *testing.T) {
	principal, session, operation, version, field := uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New()
	body := `{"questionnaire_version_id":"` + version.String() + `","answers":[{"field_id":"` + field.String() + `","values":["private"]}]}`
	for _, tc := range []struct {
		name, body, key string
		err             error
		status, writes  int
	}{
		{"save", body, operation.String(), nil, 200, 1}, {"missing-key", body, "", nil, 400, 0}, {"unknown-property", strings.TrimSuffix(body, "}") + `,"principal_id":"` + uuid.NewString() + `"}`, operation.String(), nil, 400, 0}, {"version-conflict", body, operation.String(), pg.ErrQuestionnairePreparationConflict, 409, 1}, {"invalid-answers", body, operation.String(), activity.ErrInvalidQuestionnaireAnswers, 400, 1}, {"unavailable", body, operation.String(), pg.ErrQuestionnairePreparationUnavailable, 409, 1}, {"failure", body, operation.String(), errors.New("private internal failure"), 500, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			app := &prepApplication{err: tc.err}
			engine := gin.New()
			NewSessionQuestionnaireHandler(app, func(*gin.Context) (uuid.UUID, error) { return principal, nil }).RegisterRoutes(engine.Group("/api/v1/xiangwan"))
			req := httptest.NewRequest(http.MethodPost, "/api/v1/xiangwan/me/questionnaire-answers/"+session.String(), strings.NewReader(tc.body))
			req.Header.Set("Content-Type", "application/json")
			if tc.key != "" {
				req.Header.Set("Idempotency-Key", tc.key)
			}
			rec := httptest.NewRecorder()
			engine.ServeHTTP(rec, req)
			if rec.Code != tc.status || app.writes != tc.writes {
				t.Fatalf("status/writes %d/%d body=%s", rec.Code, app.writes, rec.Body.String())
			}
			if app.writes > 0 && (app.principal != principal || app.session != session || app.operation != operation || app.version != version) {
				t.Fatal("untrusted write identity")
			}
			if strings.Contains(rec.Body.String(), "private") {
				t.Fatal("private response leak")
			}
		})
	}
}
