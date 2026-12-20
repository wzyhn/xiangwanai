package xiangwanapi

import (
	admin "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	"github.com/wzyhn/xiangwanai/internal/pkg/errx"
	"github.com/wzyhn/xiangwanai/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

func (handler *AdminCatalogHandler) ListPresentationRoles(c *gin.Context) {
	principal, ok := handler.principal(c)
	if !ok || !validAdminQuery(c) {
		return
	}
	catalog, ok := handler.catalog.(admin.PresentationRoleCatalog)
	if !ok {
		writeError(c, errx.NewInternal("presentation catalogue unavailable"))
		return
	}
	items, err := catalog.ListPresentationRoles(c.Request.Context(), principal)
	if err != nil {
		writeAdminCatalogError(c, err)
		return
	}
	response.OK(c, gin.H{"items": items})
}
func (handler *AdminCatalogHandler) CreatePresentationRole(c *gin.Context) {
	handler.changePresentationRole(c, "create")
}
func (handler *AdminCatalogHandler) UpdatePresentationRole(c *gin.Context) {
	handler.changePresentationRole(c, "update")
}
func (handler *AdminCatalogHandler) DeletePresentationRole(c *gin.Context) {
	handler.changePresentationRole(c, "delete")
}
func (handler *AdminCatalogHandler) changePresentationRole(c *gin.Context, action string) {
	principal, ok := handler.principal(c)
	if !ok || !validAdminWriteRequest(c) {
		return
	}
	catalog, ok := handler.catalog.(admin.PresentationRoleCatalog)
	if !ok {
		writeError(c, errx.NewInternal("presentation catalogue unavailable"))
		return
	}
	operationID, err := parseOperationKey(c)
	if err != nil {
		writeError(c, err)
		return
	}
	var payload struct {
		Name            string `json:"name"`
		Active          bool   `json:"active"`
		ExpectedVersion int64  `json:"expected_version"`
	}
	if err = decodeAdminCatalogJSON(c, &payload); err != nil {
		writeError(c, err)
		return
	}
	result, err := catalog.ChangePresentationRole(c.Request.Context(), admin.ChangePresentationRoleCommand{ActorID: principal.PrincipalID, IdentityLinkID: principal.IdentityLinkID, OperationID: operationID, RequestID: adminRequestID(c), Action: action, Code: c.Param("role_code"), Name: payload.Name, Active: payload.Active, ExpectedVersion: payload.ExpectedVersion})
	if err != nil {
		writeAdminCatalogError(c, err)
		return
	}
	if action == "create" {
		response.Created(c, result)
	} else {
		response.OK(c, result)
	}
}
