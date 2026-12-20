package postgres

import (
	"context"
	"strconv"

	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity"
	activitypostgres "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity/postgres"
	admin "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/coupon"
	couponpostgres "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/coupon/postgres"
	"github.com/google/uuid"
)

func (catalog *Catalog) ListConsumerUserCoupons(ctx context.Context, principal admin.Principal, userID uuid.UUID, state coupon.MyCouponState, cursor string, limit int) (admin.ConsumerUserCouponPage, error) {
	if !catalog.valid(ctx) || userID == uuid.Nil || !coupon.ValidMyCouponState(state) || len(cursor) > 2048 || limit < 1 || limit > coupon.MaxMyCouponsLimit {
		return admin.ConsumerUserCouponPage{}, admin.ErrInvalidCatalogRequest
	}
	tx, err := catalog.beginAuthorizedRead(ctx, principal)
	if err != nil {
		return admin.ConsumerUserCouponPage{}, err
	}
	defer func() { _ = tx.Rollback() }()
	var exists bool
	if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1"+consumerUserFrom+" AND p.id=$2)", catalog.tenantID, userID).Scan(&exists); err != nil {
		return admin.ConsumerUserCouponPage{}, err
	}
	if !exists {
		return admin.ConsumerUserCouponPage{}, admin.ErrTargetNotFound
	}
	page, err := couponpostgres.NewMyCouponsReader(tx).List(ctx, coupon.MyCouponFilter{TenantID: catalog.tenantID, PrincipalID: userID, State: state, Cursor: cursor, Limit: limit, At: catalog.now().UTC()})
	if err != nil {
		return admin.ConsumerUserCouponPage{}, err
	}
	result := admin.ConsumerUserCouponPage{UserID: userID, Items: []admin.ConsumerUserCoupon{}, AsOf: page.AsOf, NextCursor: page.NextCursor}
	types, err := activitypostgres.NewRepository(tx).ListActivityTypes(ctx, catalog.tenantID)
	if err != nil {
		return result, err
	}
	typeNames := map[activity.ActivityType]string{}
	for _, kind := range types {
		typeNames[kind.Code] = kind.Name
	}
	seriesNames := map[uuid.UUID]string{}
	for _, item := range page.Items {
		label := "适用范围待核对"
		if series := item.ApplicabilityTarget.SeriesID; series != nil {
			if name, exists := seriesNames[*series]; exists {
				label = name
			} else {
				if err := tx.QueryRowContext(ctx, `SELECT title FROM xiangwan_activity_series WHERE tenant_id=$1 AND id=$2`, catalog.tenantID, *series).Scan(&label); err != nil {
					return result, err
				}
				seriesNames[*series] = label
			}
		} else if kind := item.ApplicabilityTarget.ActivityType; kind != nil {
			if name := typeNames[*kind]; name != "" {
				label = name
			}
		}
		result.Items = append(result.Items, admin.ConsumerUserCoupon{ID: item.CouponID, State: item.State, FaceValueCents: strconv.FormatInt(item.FaceValueCents, 10), MinimumOrderCents: strconv.FormatInt(item.MinimumOrderCents, 10), ValidFrom: item.ValidFrom, ExpiresAt: item.ExpiresAt, ScopeType: item.ApplicabilityTarget.ScopeType, ScopeLabel: label})
	}
	if err := catalog.auditUserRead(ctx, tx, principal, "consumer_user.coupons_read", userID, len(result.Items)); err != nil {
		return result, err
	}
	if err := tx.Commit(); err != nil {
		return result, err
	}
	return result, nil
}
