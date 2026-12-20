package xiangwanapi

import (
	admin "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	"github.com/wzyhn/xiangwanai/internal/pkg/errx"
	"github.com/wzyhn/xiangwanai/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

func (handler *AdminCatalogHandler) DeleteDraft(c *gin.Context) {
	principal, ok := handler.principal(c)
	if !ok || !validAdminWriteRequest(c) {
		return
	}
	catalog, ok := handler.catalog.(admin.DraftDeletionCatalog)
	if !ok {
		writeError(c, errx.NewInternal("draft deletion unavailable"))
		return
	}
	instanceID, err := parseCanonicalUUID(c.Param("instance_id"))
	if err != nil {
		writeError(c, errx.NewBadRequest("invalid Instance"))
		return
	}
	operationID, err := parseOperationKey(c)
	if err != nil {
		writeError(c, err)
		return
	}
	var payload struct {
		ExpectedVersion int64  `json:"expected_version"`
		Reason          string `json:"reason"`
	}
	if err = decodeAdminCatalogJSON(c, &payload); err != nil {
		writeError(c, err)
		return
	}
	result, err := catalog.DeleteDraft(c.Request.Context(), admin.DeleteDraftCommand{ActorID: principal.PrincipalID, IdentityLinkID: principal.IdentityLinkID, OperationID: operationID, RequestID: adminRequestID(c), InstanceID: instanceID, ExpectedVersion: payload.ExpectedVersion, Reason: payload.Reason})
	if err != nil {
		writeAdminCatalogError(c, err)
		return
	}
	response.OK(c, result)
}
