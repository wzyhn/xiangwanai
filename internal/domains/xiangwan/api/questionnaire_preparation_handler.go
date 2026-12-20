package xiangwanapi

import (
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity"
	activitypostgres "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity/postgres"
	"github.com/wzyhn/xiangwanai/internal/pkg/errx"
	"github.com/wzyhn/xiangwanai/internal/pkg/response"
	"context"
	"errors"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

func (h *SessionQuestionnaireHandler) SaveQuestionnaireAnswers(c *gin.Context) {
	c.Header("Cache-Control", "private, no-store")
	if h == nil || h.service == nil || h.principal == nil {
		writeError(c, errx.NewInternal("questionnaire save unavailable"))
		return
	}
	principal, err := h.principal(c)
	if err != nil {
		writeError(c, err)
		return
	}
	session, err := parseCanonicalUUID(c.Param("session_id"))
	if err != nil || len(c.Request.URL.Query()) != 0 || c.ContentType() != "application/json" || len(c.Request.Header.Values("Idempotency-Key")) != 1 {
		writeError(c, errx.NewBadRequest("invalid questionnaire target"))
		return
	}
	operation, err := parseCanonicalUUID(c.GetHeader("Idempotency-Key"))
	if err != nil || operation.Version() != 4 {
		writeError(c, errx.NewBadRequest("invalid questionnaire operation"))
		return
	}
	var input struct {
		Version string `json:"questionnaire_version_id"`
		Answers []struct {
			FieldID string   `json:"field_id"`
			Values  []string `json:"values"`
		} `json:"answers"`
	}
	if err = decodeAdminCatalogJSON(c, &input); err != nil {
		writeError(c, errx.NewBadRequest("invalid questionnaire answers"))
		return
	}
	version, err := parseCanonicalUUID(input.Version)
	if err != nil {
		writeError(c, errx.NewBadRequest("invalid questionnaire version"))
		return
	}
	answers := make([]activity.QuestionnaireAnswer, 0, len(input.Answers))
	for _, answer := range input.Answers {
		field, parseErr := parseCanonicalUUID(answer.FieldID)
		if parseErr != nil {
			writeError(c, errx.NewBadRequest("invalid questionnaire field"))
			return
		}
		answers = append(answers, activity.QuestionnaireAnswer{FieldID: field, Values: answer.Values})
	}
	writer, ok := h.service.(interface {
		SaveQuestionnaireAnswers(context.Context, uuid.UUID, uuid.UUID, uuid.UUID, uuid.UUID, []activity.QuestionnaireAnswer) error
	})
	if !ok {
		writeError(c, errx.NewInternal("questionnaire save unavailable"))
		return
	}
	err = writer.SaveQuestionnaireAnswers(c.Request.Context(), principal, session, operation, version, answers)
	switch {
	case err == nil:
		response.OK(c, gin.H{"saved": true, "session_id": session.String(), "questionnaire_version_id": version.String()})
	case errors.Is(err, activity.ErrInvalidQuestionnaireAnswers):
		writeError(c, errx.NewBadRequest("invalid questionnaire answers"))
	case errors.Is(err, activitypostgres.ErrQuestionnairePreparationConflict), errors.Is(err, activitypostgres.ErrQuestionnairePreparationUnavailable), errors.Is(err, activity.ErrQuestionnaireUnavailable):
		writeError(c, errx.NewConflict("registration preparation changed; reload before continuing"))
	default:
		writeSessionQuestionnaireError(c, err)
	}
}
