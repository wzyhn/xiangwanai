package xiangwanapi

import (
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/resource"
	"github.com/wzyhn/xiangwanai/internal/pkg/errx"
	"github.com/wzyhn/xiangwanai/internal/pkg/response"
	"errors"
	"github.com/gin-gonic/gin"
)

func (handler *AdminCatalogHandler) SetWorksWorkflow(value resource.WorksWorkflow) {
	if handler != nil {
		handler.works = value
	}
}
func (handler *AdminCatalogHandler) ListWorks(c *gin.Context) {
	actor, ok := handler.principal(c)
	if !ok || !validAdminQuery(c, "page", "page_size", "instance_id", "author_id", "kind", "status") {
		return
	}
	if handler.works == nil {
		writeError(c, errx.NewInternal("works unavailable"))
		return
	}
	page, size, ok := parseWorkPage(c)
	if !ok {
		return
	}
	instance, ok := parseOptionalAdminUUID(c, "instance_id")
	if !ok {
		return
	}
	author, ok := parseOptionalAdminUUID(c, "author_id")
	if !ok {
		return
	}
	result, err := handler.works.ListWorks(c.Request.Context(), resource.WorkActor{ActorID: actor.PrincipalID, IdentityLinkID: actor.IdentityLinkID, RequestID: adminRequestID(c)}, resource.WorkQuery{InstanceID: instance, AuthorID: author, Kind: c.Query("kind"), Status: c.Query("status"), Page: page, PageSize: size})
	if err != nil {
		writeReviewResourceError(c, err)
		return
	}
	c.Header("Cache-Control", "private, no-store")
	response.OK(c, result)
}
func (handler *AdminCatalogHandler) GetWork(c *gin.Context) {
	actor, ok := handler.principal(c)
	if !ok || !validAdminQuery(c) {
		return
	}
	if handler.works == nil {
		writeError(c, errx.NewInternal("works unavailable"))
		return
	}
	id, err := parseCanonicalUUID(c.Param("work_id"))
	if err != nil {
		writeError(c, errx.NewBadRequest("invalid work"))
		return
	}
	result, err := handler.works.GetWork(c.Request.Context(), resource.WorkActor{ActorID: actor.PrincipalID, IdentityLinkID: actor.IdentityLinkID, RequestID: adminRequestID(c)}, id)
	if err != nil {
		writeReviewResourceError(c, err)
		return
	}
	c.Header("Cache-Control", "private, no-store")
	response.OK(c, result)
}
func (handler *AdminCatalogHandler) SaveWork(c *gin.Context)      { handler.changeWork(c, "save") }
func (handler *AdminCatalogHandler) PublishWork(c *gin.Context)   { handler.changeWork(c, "publish") }
func (handler *AdminCatalogHandler) UnpublishWork(c *gin.Context) { handler.changeWork(c, "unpublish") }
func (handler *AdminCatalogHandler) SortWork(c *gin.Context)      { handler.changeWork(c, "sort") }
func (handler *AdminCatalogHandler) DeleteWork(c *gin.Context)    { handler.changeWork(c, "delete") }
func (handler *AdminCatalogHandler) changeWork(c *gin.Context, action string) {
	actor, ok := handler.principal(c)
	if !ok || !validAdminWriteRequest(c) {
		return
	}
	if handler.works == nil {
		writeError(c, errx.NewInternal("works unavailable"))
		return
	}
	operation, err := parseOperationKey(c)
	if err != nil {
		writeError(c, err)
		return
	}
	command := resource.WorkCommand{ActorID: actor.PrincipalID, IdentityLinkID: actor.IdentityLinkID, OperationID: operation, RequestID: adminRequestID(c), Action: action}
	if c.Param("work_id") != "" {
		command.WorkID, err = parseCanonicalUUID(c.Param("work_id"))
		if err != nil {
			writeError(c, errx.NewBadRequest("invalid work"))
			return
		}
	}
	var p struct {
		ExpectedVersion int64               `json:"expected_version"`
		Reason          string              `json:"reason"`
		Draft           *resource.WorkDraft `json:"draft"`
		SortOrder       *int                `json:"sort_order"`
	}
	if err = decodeAdminCatalogJSON(c, &p); err != nil {
		writeError(c, err)
		return
	}
	if (action == "save") != (p.Draft != nil) || (action == "sort") != (p.SortOrder != nil) {
		writeError(c, errx.NewBadRequest("invalid work action"))
		return
	}
	command.ExpectedVersion = p.ExpectedVersion
	command.Reason = p.Reason
	if p.Draft != nil {
		command.Draft = *p.Draft
	}
	if p.SortOrder != nil {
		command.SortOrder = *p.SortOrder
	}
	result, err := handler.works.WriteWork(c.Request.Context(), command)
	if errors.Is(err, resource.ErrWorkVersionConflict) {
		writeErrorWithData(c, errx.NewConflict("作品版本已更新，请核对最新版本。"), gin.H{"reason": "work_version_conflict"})
		return
	}
	if err != nil {
		writeReviewResourceError(c, err)
		return
	}
	c.Header("Cache-Control", "private, no-store")
	response.OK(c, result)
}

type PublicWorksHandler struct{ reader resource.PublicWorksReader }

func NewPublicWorksHandler(reader resource.PublicWorksReader) *PublicWorksHandler {
	return &PublicWorksHandler{reader: reader}
}
func (h *PublicWorksHandler) RegisterRoutes(group *gin.RouterGroup) {
	group.GET("/work-activities", h.Activities)
	group.GET("/works", h.List)
	group.GET("/works/:work_id", h.Detail)
}
func (h *PublicWorksHandler) Activities(c *gin.Context) {
	if h == nil || h.reader == nil {
		writeError(c, errx.NewInternal("works unavailable"))
		return
	}
	if !validAdminQuery(c, "page", "page_size") {
		return
	}
	page, size, ok := parseWorkPage(c)
	if !ok {
		return
	}
	result, err := h.reader.ListPublicWorkActivities(c.Request.Context(), page, size)
	if err != nil {
		writeError(c, errx.NewInternal("works read failed"))
		return
	}
	c.Header("Cache-Control", "no-store")
	response.OK(c, result)
}
func (h *PublicWorksHandler) List(c *gin.Context) {
	if h == nil || h.reader == nil {
		writeError(c, errx.NewInternal("works unavailable"))
		return
	}
	if !validAdminQuery(c, "page", "page_size", "instance_id", "kind") {
		return
	}
	page, size, ok := parseWorkPage(c)
	if !ok {
		return
	}
	id, ok := parseOptionalAdminUUID(c, "instance_id")
	if !ok {
		return
	}
	if kind := c.Query("kind"); kind != "" && kind != "image" && kind != "video" && kind != "link" {
		writeError(c, errx.NewBadRequest("invalid work kind"))
		return
	}
	result, err := h.reader.ListPublicWorks(c.Request.Context(), resource.WorkQuery{InstanceID: id, Kind: c.Query("kind"), Page: page, PageSize: size})
	if err != nil {
		if errors.Is(err, resource.ErrInvalidReviewResourceCommand) {
			writeError(c, errx.NewBadRequest("invalid works query"))
		} else {
			writeError(c, errx.NewInternal("works read failed"))
		}
		return
	}
	c.Header("Cache-Control", "no-store")
	response.OK(c, result)
}

// Work stores require bounded positive pagination; optional HTTP inputs must
// acquire their defaults before reaching that boundary, including empty lists.
func parseWorkPage(c *gin.Context) (int, int, bool) {
	page, size, ok := parseAdminPage(c)
	if !ok {
		return 0, 0, false
	}
	if page == 0 {
		page = 1
	}
	if size == 0 {
		size = 20
	}
	if page > 1000000 || size > 50 {
		writeError(c, errx.NewBadRequest("invalid work pagination"))
		return 0, 0, false
	}
	return page, size, true
}
func (h *PublicWorksHandler) Detail(c *gin.Context) {
	if h == nil || h.reader == nil {
		writeError(c, errx.NewInternal("works unavailable"))
		return
	}
	if !validAdminQuery(c) {
		return
	}
	id, err := parseCanonicalUUID(c.Param("work_id"))
	if err != nil {
		writeError(c, errx.NewNotFound("作品暂不可用"))
		return
	}
	meta, detail, err := h.reader.ReadPublicWork(c.Request.Context(), id)
	if err != nil {
		if errors.Is(err, resource.ErrPublicReviewTargetUnavailable) {
			writeError(c, errx.NewNotFound("作品暂不可用"))
		} else {
			writeError(c, errx.NewInternal("works read failed"))
		}
		return
	}
	documents := projectPublicReviewResponse(PublicReviewPage{Review: detail}).Documents
	c.Header("Cache-Control", "no-store")
	response.OK(c, gin.H{"work": meta, "documents": documents})
}
