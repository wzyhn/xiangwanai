package coupon

import (
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity"
	"github.com/google/uuid"
	"time"
)

// PreviewDiscount applies the same ledger, scope and ten-minute hold eligibility
// as registration. It neither issues nor holds an instrument.
func PreviewDiscount(instrument Coupon, history []Entry, series uuid.UUID, kind activity.ActivityType, price int64, at time.Time) (int64, error) {
	item, err := ProjectMyCoupon(instrument, history, at)
	if err != nil || !item.Usable || at.Before(instrument.ValidFrom) || price <= 0 || price < instrument.MinimumOrderCents || instrument.FaceValueCents > price || instrument.ExpiresAt.Before(at.Add(10*time.Minute)) {
		return 0, ErrCouponUnavailable
	}
	if !scopeMatches(instrument, series, kind) {
		return 0, ErrCouponScopeMismatch
	}
	return instrument.FaceValueCents, nil
}
