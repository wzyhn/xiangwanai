package xiangwanapi

import (
	admin "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	"github.com/wzyhn/xiangwanai/internal/pkg/errx"
	"github.com/wzyhn/xiangwanai/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

type AdminQuestionnaireConfigurationRequest struct {
	Inherit               bool                             `json:"inherit"`
	ExpectedVersion       *int64                           `json:"expected_version"`
	ExpectedSeriesVersion *int64                           `json:"expected_series_version"`
	Enabled               *bool                            `json:"enabled"`
	Scope                 string                           `json:"scope"`
	PrivacyPurpose        string                           `json:"privacy_purpose"`
	PrivacyPolicyVersion  string                           `json:"privacy_policy_version"`
	Fields                []AdminQuestionnaireFieldRequest `json:"fields"`
}

func (p AdminQuestionnaireConfigurationRequest) command() (admin.QuestionnaireConfiguration, error) {
	if p.Enabled == nil || p.ExpectedVersion == nil || p.ExpectedSeriesVersion == nil {
		return admin.QuestionnaireConfiguration{}, errx.NewBadRequest("incomplete questionnaire settings")
	}
	return admin.QuestionnaireConfiguration{Inherit: p.Inherit, ExpectedVersion: *p.ExpectedVersion, ExpectedSeriesVersion: *p.ExpectedSeriesVersion, Enabled: *p.Enabled, Scope: p.Scope, PrivacyPurpose: p.PrivacyPurpose, PrivacyPolicyVersion: p.PrivacyPolicyVersion, Fields: questionnaireFieldsFromRequests(p.Fields)}, nil
}

type AdminQuestionnaireSettingsResponse struct {
	Version       int64                              `json:"version"`
	SeriesVersion int64                              `json:"series_version"`
	Enabled       bool                               `json:"enabled"`
	Scope         string                             `json:"scope"`
	Questionnaire AdminInstanceQuestionnaireResponse `json:"questionnaire"`
}

func projectQuestionnaireSettings(v admin.QuestionnaireSettings) AdminQuestionnaireSettingsResponse {
	return AdminQuestionnaireSettingsResponse{v.Version, v.SeriesVersion, v.Enabled, v.Scope, projectAdminQuestionnaire(v.Questionnaire)}
}
func (h *AdminCatalogHandler) scopedQuestionnaires(c *gin.Context) (admin.ScopedQuestionnaireCatalog, bool) {
	c.Header("Cache-Control", "private, no-store")
	v, ok := h.catalog.(admin.ScopedQuestionnaireCatalog)
	if !ok {
		writeError(c, errx.NewInternal("questionnaire configuration unavailable"))
	}
	return v, ok
}
func (h *AdminCatalogHandler) GetQuestionnaireSettings(c *gin.Context) {
	h.readQuestionnaireSettings(c, false)
}
func (h *AdminCatalogHandler) GetSeriesQuestionnaireDefaults(c *gin.Context) {
	h.readQuestionnaireSettings(c, true)
}
func (h *AdminCatalogHandler) readQuestionnaireSettings(c *gin.Context, series bool) {
	p, ok := h.principal(c)
	if !ok || !validAdminQuery(c) {
		return
	}
	workflow, ok := h.scopedQuestionnaires(c)
	if !ok {
		return
	}
	param := "instance_id"
	if series {
		param = "series_id"
	}
	id, err := parseCanonicalUUID(c.Param(param))
	if err != nil {
		writeError(c, errx.NewBadRequest("invalid questionnaire target"))
		return
	}
	var value admin.QuestionnaireSettings
	if series {
		value, err = workflow.GetSeriesQuestionnaireDefaults(c.Request.Context(), p, id)
	} else {
		value, err = workflow.GetQuestionnaireSettings(c.Request.Context(), p, id)
	}
	if err != nil {
		writeAdminCatalogError(c, err)
		return
	}
	response.OK(c, projectQuestionnaireSettings(value))
}
func (h *AdminCatalogHandler) ConfigureQuestionnaire(c *gin.Context) {
	p, ok := h.principal(c)
	if !ok || !validAdminWriteRequest(c) {
		return
	}
	workflow, ok := h.scopedQuestionnaires(c)
	if !ok {
		return
	}
	id, err := parseCanonicalUUID(c.Param("instance_id"))
	if err != nil {
		writeError(c, errx.NewBadRequest("invalid Instance ID"))
		return
	}
	operation, err := parseOperationKey(c)
	if err != nil {
		writeError(c, err)
		return
	}
	var input AdminQuestionnaireConfigurationRequest
	if err = decodeAdminCatalogJSON(c, &input); err != nil {
		writeError(c, err)
		return
	}
	configuration, err := input.command()
	if err != nil {
		writeError(c, err)
		return
	}
	result, err := workflow.ConfigureQuestionnaire(c.Request.Context(), admin.ConfigureQuestionnaireCommand{ActorID: p.PrincipalID, IdentityLinkID: p.IdentityLinkID, OperationID: operation, InstanceID: id, RequestID: adminRequestID(c), Configuration: configuration})
	if err != nil {
		writeAdminCatalogError(c, err)
		return
	}
	response.OK(c, projectQuestionnaireSettings(result))
}
