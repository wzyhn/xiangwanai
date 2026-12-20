package xiangwanapi

import (
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/resource"
	"github.com/wzyhn/xiangwanai/internal/pkg/errx"
	"github.com/wzyhn/xiangwanai/internal/pkg/response"
	"encoding/json"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

func (handler *AdminCatalogHandler) managedWorkflow(c *gin.Context) (resource.ManagedReviewWorkflow, bool) {
	c.Header("Cache-Control", "private, no-store")
	workflow, ok := handler.reviewWriter.(resource.ManagedReviewWorkflow)
	if !ok {
		writeError(c, errx.NewInternal("review workflow unavailable"))
	}
	return workflow, ok
}
func (handler *AdminCatalogHandler) managedIdentity(c *gin.Context) (resource.ReviewResourceListCommand, bool) {
	principal, ok := handler.principal(c)
	if !ok {
		return resource.ReviewResourceListCommand{}, false
	}
	id, err := parseCanonicalUUID(c.Param("instance_id"))
	if err != nil {
		writeError(c, errx.NewBadRequest("invalid Instance ID"))
		return resource.ReviewResourceListCommand{}, false
	}
	return resource.ReviewResourceListCommand{ActorID: principal.PrincipalID, IdentityLinkID: principal.IdentityLinkID, InstanceID: id, RequestID: adminRequestID(c)}, true
}
func (handler *AdminCatalogHandler) GetManagedReview(c *gin.Context) {
	workflow, ok := handler.managedWorkflow(c)
	if !ok || !validAdminQuery(c, "preview") {
		return
	}
	preview, hasPreview := c.GetQuery("preview")
	if _, supplied := c.Request.URL.Query()["preview"]; supplied && (!hasPreview || preview != "publication") {
		writeError(c, errx.NewBadRequest("invalid review preview option"))
		return
	}
	cmd, ok := handler.managedIdentity(c)
	if !ok {
		return
	}
	cmd.WithPublicationPreview = hasPreview
	result, err := workflow.ReadManagedReview(c.Request.Context(), cmd)
	if err != nil {
		writeReviewResourceError(c, err)
		return
	}
	response.OK(c, result)
}
func (handler *AdminCatalogHandler) SaveManagedReview(c *gin.Context) {
	handler.writeManagedReview(c, "save")
}
func (handler *AdminCatalogHandler) PublishManagedReview(c *gin.Context) {
	handler.writeManagedReview(c, "publish")
}
func (handler *AdminCatalogHandler) UnpublishManagedReview(c *gin.Context) {
	handler.writeManagedReview(c, "unpublish")
}
func (handler *AdminCatalogHandler) writeManagedReview(c *gin.Context, action string) {
	workflow, ok := handler.managedWorkflow(c)
	if !ok || !validAdminWriteRequest(c) {
		return
	}
	read, ok := handler.managedIdentity(c)
	if !ok {
		return
	}
	operation, err := parseOperationKey(c)
	if err != nil {
		writeError(c, err)
		return
	}
	cmd := resource.ManagedReviewCommand{ActorID: read.ActorID, IdentityLinkID: read.IdentityLinkID, InstanceID: read.InstanceID, RequestID: read.RequestID, OperationID: operation, Action: action}
	if action == "save" {
		var body struct {
			ExpectedVersion       int64                        `json:"expected_version"`
			ExpectedTargetVersion int64                        `json:"expected_target_version"`
			Title                 string                       `json:"title"`
			Blocks                []resource.ReviewEditorBlock `json:"blocks"`
		}
		if err = decodeAdminCatalogJSON(c, &body); err != nil {
			writeError(c, err)
			return
		}
		cmd.ExpectedVersion = body.ExpectedVersion
		cmd.ExpectedTargetVersion = body.ExpectedTargetVersion
		cmd.Title = body.Title
		cmd.Blocks = body.Blocks
	} else {
		var body struct {
			ExpectedVersion       int64           `json:"expected_version"`
			ExpectedTargetVersion int64           `json:"expected_target_version"`
			ExpectedPreviewToken  json.RawMessage `json:"expected_preview_token"`
		}
		if err = decodeAdminCatalogJSON(c, &body); err != nil {
			writeError(c, err)
			return
		}
		cmd.ExpectedVersion = body.ExpectedVersion
		cmd.ExpectedTargetVersion = body.ExpectedTargetVersion
		if len(body.ExpectedPreviewToken) != 0 {
			if action != "publish" || json.Unmarshal(body.ExpectedPreviewToken, &cmd.ExpectedPreviewToken) != nil || !resource.ValidManagedReviewPreviewToken(cmd.ExpectedPreviewToken) {
				writeError(c, errx.NewBadRequest("invalid review preview token"))
				return
			}
		}
	}
	result, err := workflow.WriteManagedReview(c.Request.Context(), cmd)
	if err != nil {
		writeReviewResourceError(c, err)
		return
	}
	response.OK(c, result)
}
func (handler *AdminCatalogHandler) GetReviewCandidates(c *gin.Context) {
	workflow, ok := handler.managedWorkflow(c)
	if !ok || !validAdminQuery(c, "instance_id") {
		return
	}
	principal, ok := handler.principal(c)
	if !ok {
		return
	}
	series, err := parseCanonicalUUID(c.Param("series_id"))
	if err != nil {
		writeError(c, errx.NewBadRequest("invalid Series ID"))
		return
	}
	var instance uuid.UUID
	if c.Query("instance_id") != "" {
		instance, err = parseCanonicalUUID(c.Query("instance_id"))
		if err != nil {
			writeError(c, errx.NewBadRequest("invalid Instance ID"))
			return
		}
	}
	result, err := workflow.ListReviewCandidates(c.Request.Context(), resource.ReviewResourceListCommand{ActorID: principal.PrincipalID, IdentityLinkID: principal.IdentityLinkID, InstanceID: instance, RequestID: adminRequestID(c)}, series)
	if err != nil {
		writeReviewResourceError(c, err)
		return
	}
	response.OK(c, gin.H{"items": result})
}
func (handler *AdminCatalogHandler) GetPreviousReview(c *gin.Context) {
	workflow, ok := handler.managedWorkflow(c)
	if !ok || !validAdminQuery(c) {
		return
	}
	cmd, ok := handler.managedIdentity(c)
	if !ok {
		return
	}
	result, err := workflow.ReadReviewSelection(c.Request.Context(), cmd)
	if err != nil {
		writeReviewResourceError(c, err)
		return
	}
	response.OK(c, result)
}
func (handler *AdminCatalogHandler) SavePreviousReview(c *gin.Context) {
	workflow, ok := handler.managedWorkflow(c)
	if !ok || !validAdminWriteRequest(c) {
		return
	}
	cmd, ok := handler.managedIdentity(c)
	if !ok {
		return
	}
	operation, err := parseOperationKey(c)
	if err != nil {
		writeError(c, err)
		return
	}
	var body struct {
		ExpectedVersion    int64           `json:"expected_version"`
		SelectedInstanceID json.RawMessage `json:"selected_instance_id"`
	}
	if err = decodeAdminCatalogJSON(c, &body); err != nil {
		writeError(c, err)
		return
	}
	var selected *uuid.UUID
	if len(body.SelectedInstanceID) == 0 {
		writeError(c, errx.NewBadRequest("selected_instance_id is required (nullable)"))
		return
	}
	if string(body.SelectedInstanceID) != "null" {
		var value string
		if json.Unmarshal(body.SelectedInstanceID, &value) != nil {
			writeError(c, errx.NewBadRequest("invalid selected Instance ID"))
			return
		}
		id, err := parseCanonicalUUID(value)
		if err != nil {
			writeError(c, errx.NewBadRequest("invalid selected Instance ID"))
			return
		}
		selected = &id
	}
	result, err := workflow.SaveReviewSelection(c.Request.Context(), cmd, operation, body.ExpectedVersion, selected)
	if err != nil {
		writeReviewResourceError(c, err)
		return
	}
	response.OK(c, result)
}
