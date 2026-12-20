package xiangwanapi

import (
	admin "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	"github.com/wzyhn/xiangwanai/internal/pkg/errx"
	"github.com/wzyhn/xiangwanai/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

func (handler *AdminCatalogHandler) ListPolicies(c *gin.Context) {
	principal, ok := handler.principal(c)
	if !ok || !validAdminQuery(c) {
		return
	}
	catalog, ok := handler.catalog.(admin.PolicyCatalog)
	if !ok {
		writeError(c, errx.NewInternal("policy catalogue unavailable"))
		return
	}
	items, err := catalog.ListPolicies(c.Request.Context(), principal)
	if err != nil {
		writeAdminCatalogError(c, err)
		return
	}
	response.OK(c, gin.H{"items": items})
}
func (handler *AdminCatalogHandler) SavePolicyDraft(c *gin.Context) { handler.changePolicy(c, "draft") }
func (handler *AdminCatalogHandler) PublishPolicy(c *gin.Context)   { handler.changePolicy(c, "publish") }
func (handler *AdminCatalogHandler) RestorePolicy(c *gin.Context)   { handler.changePolicy(c, "restore") }
func (handler *AdminCatalogHandler) changePolicy(c *gin.Context, action string) {
	principal, ok := handler.principal(c)
	if !ok || !validAdminWriteRequest(c) {
		return
	}
	catalog, ok := handler.catalog.(admin.PolicyCatalog)
	if !ok {
		writeError(c, errx.NewInternal("policy catalogue unavailable"))
		return
	}
	operationID, err := parseOperationKey(c)
	if err != nil {
		writeError(c, err)
		return
	}
	var p struct {
		ExpectedVersion int64  `json:"expected_version"`
		Content         string `json:"content"`
		Reason          string `json:"reason"`
		SourceVersion   string `json:"source_version"`
	}
	if err = decodeAdminCatalogJSON(c, &p); err != nil {
		writeError(c, err)
		return
	}
	value, err := catalog.ChangePolicy(c.Request.Context(), admin.ChangePolicyCommand{ActorID: principal.PrincipalID, IdentityLinkID: principal.IdentityLinkID, OperationID: operationID, RequestID: adminRequestID(c), Action: action, Kind: c.Param("policy_kind"), ExpectedVersion: p.ExpectedVersion, Content: p.Content, Reason: p.Reason, SourceVersion: p.SourceVersion})
	if err != nil {
		writeAdminCatalogError(c, err)
		return
	}
	response.OK(c, value)
}
