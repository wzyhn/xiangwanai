package coupon

import (
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity"
	"github.com/google/uuid"
	"testing"
	"time"
)

func TestPreviewDiscountRejectsUnavailableOrInapplicableCoupon(t *testing.T) {
	instrument, history, at := lifecycleFixture(t)
	series := uuid.New()
	price := instrument.FaceValueCents
	if instrument.MinimumOrderCents > price {
		price = instrument.MinimumOrderCents
	}
	discount, err := PreviewDiscount(instrument, history, series, activity.ActivityTypeAIRoundtable, price, at)
	if err != nil || discount != instrument.FaceValueCents {
		t.Fatalf("available quote: %d %v", discount, err)
	}
	for _, test := range []struct {
		name   string
		change func(*Coupon)
		price  int64
	}{
		{"free", func(*Coupon) {}, 0},
		{"face exceeds price", func(*Coupon) {}, instrument.FaceValueCents - 1},
		{"minimum", func(c *Coupon) { c.MinimumOrderCents = price + 1 }, price},
		{"not started", func(c *Coupon) { c.ValidFrom = at.Add(time.Hour) }, price},
		{"hold would expire", func(c *Coupon) { c.ExpiresAt = at.Add(9 * time.Minute) }, price},
		{"other series", func(c *Coupon) {
			id := uuid.New()
			c.ScopeType = ScopeTypeSeries
			c.ScopeSeriesID = &id
			c.ScopeActivityType = nil
		}, price},
		{"other type", func(c *Coupon) { kind := activity.ActivityTypeSpecialEvent; c.ScopeActivityType = &kind }, price},
	} {
		t.Run(test.name, func(t *testing.T) {
			copy := instrument
			test.change(&copy)
			if _, err := PreviewDiscount(copy, history, series, activity.ActivityTypeAIRoundtable, test.price, at); err == nil {
				t.Fatal("unavailable Coupon accepted")
			}
		})
	}
	held, err := Hold(HoldCommand{Instrument: instrument, History: history, OrderID: uuid.New(), RegistrationID: uuid.New(), SeriesID: series, ActivityType: activity.ActivityTypeAIRoundtable, OriginalPriceCents: price, HoldExpiresAt: at.Add(10 * time.Minute), At: at, RecordedAt: at})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = PreviewDiscount(instrument, append(history, held), series, activity.ActivityTypeAIRoundtable, price, at); err == nil {
		t.Fatal("held Coupon accepted")
	}
}
