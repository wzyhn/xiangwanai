package xiangwanapi

import (
	"errors"
	"strconv"

	admin "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/coupon"
	couponpostgres "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/coupon/postgres"
	"github.com/wzyhn/xiangwanai/internal/pkg/errx"
	"github.com/wzyhn/xiangwanai/internal/pkg/response"
	"github.com/gin-gonic/gin"
)

func (handler *AdminCatalogHandler) GetConsumerUserCoupons(c *gin.Context) {
	c.Header("Cache-Control", "private, no-store")
	if handler == nil {
		writeError(c, errx.NewInternal("user coupon reader unavailable"))
		return
	}
	catalog, ok := handler.catalog.(admin.ConsumerUserCouponCatalog)
	if !ok {
		writeError(c, errx.NewInternal("user coupon reader unavailable"))
		return
	}
	if !validAdminQuery(c, "state", "cursor", "limit") {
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
	state := coupon.MyCouponState(c.DefaultQuery("state", "available"))
	limit := coupon.DefaultMyCouponsLimit
	if raw, exists := c.GetQuery("limit"); exists {
		limit, err = strconv.Atoi(raw)
		if err != nil || strconv.Itoa(limit) != raw {
			writeError(c, errx.NewBadRequest("invalid coupon page size"))
			return
		}
	}
	if !coupon.ValidMyCouponState(state) || limit < 1 || limit > coupon.MaxMyCouponsLimit || len(c.Query("cursor")) > 2048 {
		writeError(c, errx.NewBadRequest("invalid user coupon query"))
		return
	}
	result, err := catalog.ListConsumerUserCoupons(c.Request.Context(), principal, userID, state, c.Query("cursor"), limit)
	switch {
	case errors.Is(err, couponpostgres.ErrInvalidMyCouponsCursor), errors.Is(err, couponpostgres.ErrInvalidMyCouponsFilter):
		writeError(c, errx.NewBadRequest("invalid coupon cursor"))
	case errors.Is(err, couponpostgres.ErrStaleMyCouponsCursor):
		writeError(c, errx.NewConflict("coupon snapshot expired"))
	case err != nil:
		writeAdminCatalogError(c, err)
	default:
		response.OK(c, result)
	}
}
