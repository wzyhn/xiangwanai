package xiangwanadmin

import (
	"context"
	"time"

	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/coupon"
	"github.com/google/uuid"
)

// Read-only consumer instrument metadata. Ledger/provider evidence is omitted.
type ConsumerUserCoupon struct {
	ID                uuid.UUID            `json:"id"`
	State             coupon.MyCouponState `json:"state"`
	FaceValueCents    string               `json:"face_value_cents"`
	MinimumOrderCents string               `json:"minimum_order_cents"`
	ValidFrom         time.Time            `json:"valid_from"`
	ExpiresAt         time.Time            `json:"expires_at"`
	ScopeType         coupon.ScopeType     `json:"scope_type"`
	ScopeLabel        string               `json:"scope_label"`
}

type ConsumerUserCouponPage struct {
	UserID     uuid.UUID            `json:"user_id"`
	Items      []ConsumerUserCoupon `json:"items"`
	AsOf       time.Time            `json:"as_of"`
	NextCursor string               `json:"next_cursor"`
}

type ConsumerUserCouponCatalog interface {
	ListConsumerUserCoupons(context.Context, Principal, uuid.UUID, coupon.MyCouponState, string, int) (ConsumerUserCouponPage, error)
}
