package xiangwanapi

import (
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/people"
	"github.com/wzyhn/xiangwanai/internal/pkg/errx"
	"github.com/wzyhn/xiangwanai/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

const consumerUserOverviewHeader = "X-Xiangwan-User-Overview"

func (handler *AdminCatalogHandler) leaderCatalog(c *gin.Context) (xiangwanadmin.InstanceLeaderCatalog, bool) {
	if handler != nil && handler.catalog != nil {
		if value, ok := handler.catalog.(xiangwanadmin.InstanceLeaderCatalog); ok {
			return value, true
		}
	}
	writeError(c, errx.NewInternal("Instance leader catalog is unavailable"))
	return nil, false
}

// SearchConsumerUsers is a read-only POST so phone/name searches never enter
// URLs. Session/Origin/CSRF checks still apply; the reader audits before return.
func (handler *AdminCatalogHandler) SearchConsumerUsers(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	catalog, ok := handler.leaderCatalog(c)
	if !ok || !validAdminWriteRequest(c) {
		return
	}
	principal, ok := handler.principal(c)
	if !ok {
		return
	}
	overview := c.Request.Header.Values(consumerUserOverviewHeader)
	if len(overview) > 0 && (len(overview) != 1 || overview[0] != "1") {
		writeError(c, errx.NewBadRequest("invalid user overview preference"))
		return
	}
	var body struct {
		Query    string `json:"query"`
		Page     int    `json:"page"`
		PageSize int    `json:"page_size"`
	}
	if err := decodeAdminCatalogJSON(c, &body); err != nil {
		writeError(c, err)
		return
	}
	search := catalog.SearchConsumerUsers
	if len(overview) == 1 {
		if reader, supported := catalog.(xiangwanadmin.ConsumerUserOverviewCatalog); supported {
			search = reader.SearchConsumerUserOverview
		}
	}
	result, err := search(c.Request.Context(), principal, body.Query, body.Page, body.PageSize)
	if err != nil {
		writeAdminCatalogError(c, err)
		return
	}
	response.OK(c, result)
}

func (handler *AdminCatalogHandler) GetConsumerUserActivities(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	catalog, ok := handler.leaderCatalog(c)
	if !ok || !validAdminQuery(c, "page", "page_size", "kind", "status", "role") {
		return
	}
	principal, ok := handler.principal(c)
	if !ok {
		return
	}
	userID, err := parseCanonicalUUID(c.Param("user_id"))
	if err != nil {
		writeError(c, errx.NewBadRequest("invalid consumer user id"))
		return
	}
	page, size, ok := parseAdminPage(c)
	if !ok {
		return
	}
	filter := xiangwanadmin.UserActivityFilter{Kind: c.Query("kind"), Status: c.Query("status"), Role: c.Query("role")}
	if !xiangwanadmin.ValidUserActivityFilter(filter) {
		writeError(c, errx.NewBadRequest("invalid user activity filter"))
		return
	}
	var result xiangwanadmin.UserActivityPage
	if filtered, supported := catalog.(xiangwanadmin.ConsumerUserActivityCatalog); supported {
		result, err = filtered.ListConsumerUserActivities(c.Request.Context(), principal, userID, filter, page, size)
	} else if filter != (xiangwanadmin.UserActivityFilter{}) {
		writeError(c, errx.NewInternal("user activity filtering unavailable"))
		return
	} else {
		result, err = catalog.GetConsumerUserActivities(c.Request.Context(), principal, userID, page, size)
	}
	if err != nil {
		writeAdminCatalogError(c, err)
		return
	}
	response.OK(c, result)
}

func (handler *AdminCatalogHandler) GetInstanceLeaders(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	catalog, ok := handler.leaderCatalog(c)
	if !ok || !validAdminQuery(c) {
		return
	}
	principal, ok := handler.principal(c)
	if !ok {
		return
	}
	id, err := parseCanonicalUUID(c.Param("instance_id"))
	if err != nil {
		writeError(c, errx.NewBadRequest("invalid Instance id"))
		return
	}
	result, err := catalog.GetInstanceLeaders(c.Request.Context(), principal, id)
	if err != nil {
		writeAdminCatalogError(c, err)
		return
	}
	response.OK(c, result)
}

func (handler *AdminCatalogHandler) SaveInstanceLeaders(c *gin.Context) {
	catalog, ok := handler.leaderCatalog(c)
	if !ok || !validAdminWriteRequest(c) {
		return
	}
	principal, ok := handler.principal(c)
	if !ok {
		return
	}
	operation, err := parseOperationKey(c)
	if err != nil {
		writeError(c, err)
		return
	}
	id, err := parseCanonicalUUID(c.Param("instance_id"))
	if err != nil {
		writeError(c, errx.NewBadRequest("invalid Instance id"))
		return
	}
	var body struct {
		ExpectedVersion int64                      `json:"expected_version"`
		Items           *[]people.LeaderAssignment `json:"items"`
	}
	if err := decodeAdminCatalogJSON(c, &body); err != nil {
		writeError(c, err)
		return
	}
	if body.Items == nil {
		writeError(c, errx.NewBadRequest("leader items are required"))
		return
	}
	result, err := catalog.SaveInstanceLeaders(c.Request.Context(), xiangwanadmin.SaveInstanceLeadersCommand{
		ActorID: principal.PrincipalID, IdentityLinkID: principal.IdentityLinkID, OperationID: operation,
		RequestID: adminRequestID(c), InstanceID: id, ExpectedVersion: body.ExpectedVersion, Items: *body.Items,
	})
	if err != nil {
		writeAdminCatalogError(c, err)
		return
	}
	response.OK(c, result)
}
