package xiangwanapi

import (
	bookingpostgres "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/booking/postgres"
	"github.com/wzyhn/xiangwanai/internal/pkg/errx"
	"github.com/wzyhn/xiangwanai/internal/pkg/response"
	"context"
	"encoding/json"
	"errors"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

type registrationPreviewApplication interface {
	Preview(context.Context, uuid.UUID, uuid.UUID, bookingpostgres.RegistrationPreviewRequest) (bookingpostgres.RegistrationPreview, error)
}
type RegistrationPreviewHandler struct {
	reader    registrationPreviewApplication
	principal PrincipalResolver
}

func NewRegistrationPreviewHandler(reader registrationPreviewApplication, principal PrincipalResolver) *RegistrationPreviewHandler {
	return &RegistrationPreviewHandler{reader, principal}
}
func (h *RegistrationPreviewHandler) RegisterRoutes(group *gin.RouterGroup) {
	group.POST("/me/registration-preview/:session_id", h.Preview)
}
func (h *RegistrationPreviewHandler) Preview(c *gin.Context) {
	c.Header("Cache-Control", "private, no-store")
	if h == nil || h.reader == nil || h.principal == nil {
		writeError(c, errx.NewInternal("registration preview unavailable"))
		return
	}
	owner, err := h.principal(c)
	if err != nil {
		writeError(c, err)
		return
	}
	session, err := parseCanonicalUUID(c.Param("session_id"))
	if err != nil || len(c.Request.URL.Query()) != 0 || c.ContentType() != "application/json" {
		writeError(c, errx.NewBadRequest("invalid registration preview"))
		return
	}
	var body struct {
		Publication   *int64          `json:"instance_publication_version"`
		Price         *int64          `json:"price_cents"`
		Questionnaire json.RawMessage `json:"questionnaire_version_id"`
		Coupon        *string         `json:"coupon_id"`
		Privacy       string          `json:"privacy_policy_version"`
		Contact       string          `json:"contact_policy_version"`
	}
	if err = decodeAdminCatalogJSON(c, &body); err != nil || body.Publication == nil || *body.Publication < 1 || body.Price == nil || *body.Price < 0 || len(body.Questionnaire) == 0 || !validPublicPolicyVersion(body.Privacy) || !validPublicPolicyVersion(body.Contact) {
		writeError(c, errx.NewBadRequest("invalid registration preview"))
		return
	}
	input := bookingpostgres.RegistrationPreviewRequest{PublicationVersion: *body.Publication, PriceCents: *body.Price, PrivacyVersion: body.Privacy, ContactVersion: body.Contact}
	if string(body.Questionnaire) != "null" {
		var text string
		if json.Unmarshal(body.Questionnaire, &text) != nil {
			writeError(c, errx.NewBadRequest("invalid questionnaire version"))
			return
		}
		id, parseErr := parseCanonicalUUID(text)
		if parseErr != nil {
			writeError(c, errx.NewBadRequest("invalid questionnaire version"))
			return
		}
		input.QuestionnaireID = &id
	}
	if body.Coupon != nil {
		id, parseErr := parseCanonicalUUID(*body.Coupon)
		if parseErr != nil {
			writeError(c, errx.NewBadRequest("invalid Coupon"))
			return
		}
		input.CouponID = &id
	}
	result, err := h.reader.Preview(c.Request.Context(), owner, session, input)
	if errors.Is(err, bookingpostgres.ErrRegistrationPreviewCouponUnavailable) {
		writeCreateRegistrationConflict(c, "Registration coupon unavailable", CreateRegistrationConflictCouponUnavailable)
		return
	}
	if errors.Is(err, bookingpostgres.ErrRegistrationPreviewConflict) {
		writeError(c, errx.NewConflict("registration preparation changed; refresh before submitting"))
		return
	}
	if err != nil {
		writeError(c, errx.NewInternal("registration preview unavailable"))
		return
	}
	response.OK(c, result)
}
