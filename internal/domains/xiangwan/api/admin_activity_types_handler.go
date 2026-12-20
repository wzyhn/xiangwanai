package xiangwanapi

import (
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity"
	xiangwanadmin "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	"github.com/wzyhn/xiangwanai/internal/pkg/errx"
	"github.com/wzyhn/xiangwanai/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

func (handler *AdminCatalogHandler) ListActivityTypes(c *gin.Context) {
	principal, ok := handler.principal(c)
	if !ok || !validAdminQuery(c) {
		return
	}
	catalog, ok := handler.catalog.(xiangwanadmin.ActivityTypeCatalog)
	if !ok {
		writeError(c, errx.NewInternal("activity type catalogue unavailable"))
		return
	}
	items, err := catalog.ListActivityTypes(c.Request.Context(), principal)
	if err != nil {
		writeAdminCatalogError(c, err)
		return
	}
	response.OK(c, gin.H{"items": items})
}

func (handler *AdminCatalogHandler) CreateActivityType(c *gin.Context) {
	handler.changeActivityType(c, "create")
}
func (handler *AdminCatalogHandler) DeleteActivityType(c *gin.Context) {
	handler.changeActivityType(c, "delete")
}

func (handler *AdminCatalogHandler) changeActivityType(c *gin.Context, action string) {
	principal, ok := handler.principal(c)
	if !ok || !validAdminWriteRequest(c) {
		return
	}
	catalog, ok := handler.catalog.(xiangwanadmin.ActivityTypeCatalog)
	if !ok {
		writeError(c, errx.NewInternal("activity type catalogue unavailable"))
		return
	}
	operationID, err := parseOperationKey(c)
	if err != nil {
		writeError(c, err)
		return
	}
	var payload struct {
		Name            string `json:"name"`
		ExpectedVersion int64  `json:"expected_version"`
	}
	if err := decodeAdminCatalogJSON(c, &payload); err != nil {
		writeError(c, err)
		return
	}
	value, err := catalog.ChangeActivityType(c.Request.Context(), xiangwanadmin.ChangeActivityTypeCommand{
		ActorID: principal.PrincipalID, IdentityLinkID: principal.IdentityLinkID, OperationID: operationID, RequestID: adminRequestID(c), Action: action, Code: activity.ActivityType(c.Param("type_code")), Name: payload.Name, ExpectedVersion: payload.ExpectedVersion,
	})
	if err != nil {
		writeAdminCatalogError(c, err)
		return
	}
	if action == "create" {
		response.Created(c, value)
	} else {
		response.OK(c, value)
	}
}
