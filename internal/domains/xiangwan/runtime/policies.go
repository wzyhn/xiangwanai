package xiangwanruntime

import (
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity"
	activitypostgres "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity/postgres"
	"github.com/wzyhn/xiangwanai/internal/pkg/errx"
	"github.com/wzyhn/xiangwanai/internal/pkg/response"
	"database/sql"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"net/http"
)

func managedPolicyBoundary(db *sql.DB, tenant uuid.UUID) gin.HandlerFunc {
	return func(c *gin.Context) {
		values, err := activitypostgres.ReadPublishedPolicies(c.Request.Context(), db, tenant)
		if err != nil {
			_ = c.Error(err)
			c.PureJSON(http.StatusServiceUnavailable, response.Body{Code: int(errx.CodeInternal), Message: "政策暂时无法核对，请稍后重试"})
			c.Abort()
			return
		}
		c.Request = c.Request.WithContext(activity.WithPublishedPolicies(c.Request.Context(), values))
		c.Next()
	}
}
