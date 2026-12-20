package refundpostgres

import (
	"context"
	"fmt"
	"time"

	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/payment"
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/refund"

	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/coupon"
	couponpostgres "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/coupon/postgres"
	"github.com/google/uuid"
)

func couponRefundAdjustmentState(
	ledger couponpostgres.Ledger,
	orderID uuid.UUID,
	fullCashRefund bool,
) (bool, *coupon.Entry, error) {
	var redeemed *coupon.Entry
	released := false
	for index := range ledger.Entries {
		entry := ledger.Entries[index]
		if entry.OrderID == nil || *entry.OrderID != orderID {
			continue
		}
		switch entry.EntryType {
		case coupon.EntryTypeReleased:
			released = true
		case coupon.EntryTypeRedeemed:
			cloned := entry
			redeemed = &cloned
		case coupon.EntryTypeRestored, coupon.EntryTypeForfeited:
			if redeemed == nil || entry.RelatedEntryID == nil ||
				*entry.RelatedEntryID != redeemed.ID {
				return false, nil, ErrRefundOperationTransaction
			}
			cloned := entry
			return fullCashRefund, &cloned, nil
		}
	}
	if redeemed != nil && released {
		return false, nil, ErrRefundOperationTransaction
	}
	if redeemed == nil {
		if released {
			return false, nil, nil
		}
		return false, nil, fmt.Errorf(
			"%w: discounted Order lacks Coupon close fact",
			ErrRefundOperationTransaction,
		)
	}
	return fullCashRefund, nil, nil
}

func cloneCouponEntry(value *coupon.Entry) *coupon.Entry {
	if value == nil {
		return nil
	}
	cloned := *value
	cloned.OrderID = cloneCouponUUID(value.OrderID)
	cloned.RegistrationID = cloneCouponUUID(value.RegistrationID)
	cloned.RelatedEntryID = cloneCouponUUID(value.RelatedEntryID)
	cloned.RefundCaseID = cloneCouponUUID(value.RefundCaseID)
	cloned.SourceCheckinEventID = cloneCouponUUID(value.SourceCheckinEventID)
	cloned.ActorID = cloneCouponUUID(value.ActorID)
	cloned.Reason = cloneCouponString(value.Reason)
	cloned.RefundPolicyVersion = cloneCouponString(value.RefundPolicyVersion)
	return &cloned
}

func cloneCouponUUID(value *uuid.UUID) *uuid.UUID {
	if value == nil {
		return nil
	}
	cloned := *value
	return &cloned
}

func cloneCouponString(value *string) *string {
	if value == nil {
		return nil
	}
	cloned := *value
	return &cloned
}

// refundCouponWriter is shared by manual completion and verified provider completion.
type refundCouponWriter interface {
	lockCouponByOrder(context.Context, uuid.UUID, uuid.UUID) (couponpostgres.Ledger, error)
	appendCouponEntry(context.Context, coupon.Entry) (coupon.Entry, error)
}

func adjustRefundCoupon(ctx context.Context, tx refundCouponWriter, order payment.Order, current refund.Case,
	actorID uuid.UUID, now, recordedAt time.Time, policy coupon.RefundPolicyEvaluator,
) (*coupon.Entry, error) {
	if order.DiscountCents == 0 || order.ActualPaidCents == nil ||
		current.SuccessfulRefundCents != *order.ActualPaidCents {
		return nil, nil
	}
	ledger, err := tx.lockCouponByOrder(ctx, order.TenantID, order.ID)
	if err != nil {
		return nil, err
	}
	needed, existing, err := couponRefundAdjustmentState(ledger, order.ID, true)
	if err != nil || !needed {
		return nil, err
	}
	if existing != nil {
		if existing.RefundCaseID == nil || *existing.RefundCaseID != current.ID {
			return nil, ErrRefundOperationTransaction
		}
		return cloneCouponEntry(existing), nil
	}
	if policy == nil {
		return nil, ErrCouponRefundPolicyUnavailable
	}
	input := coupon.RefundPolicyInput{TenantID: order.TenantID, CouponID: ledger.Instrument.ID,
		OrderID: order.ID, RegistrationID: order.RegistrationID, RefundCaseID: &current.ID,
		Trigger: coupon.RefundTriggerFullCashRefund, Reason: "full cash refund completed", EvaluatedAt: now}
	decision, err := policy.EvaluateCouponRefund(ctx, input)
	if err != nil {
		return nil, ErrCouponRefundPolicyUnavailable
	}
	if err := coupon.ValidateRefundPolicyDecision(decision); err != nil {
		return nil, ErrCouponRefundPolicyUnavailable
	}
	entry, err := coupon.ApplyRefundPolicy(coupon.ApplyRefundPolicyCommand{
		Instrument: ledger.Instrument, History: ledger.Entries, Input: input, Decision: decision,
		ActorID: actorID, RecordedAt: recordedAt,
	})
	if err != nil {
		return nil, fmt.Errorf("refund Coupon adjustment: %w", err)
	}
	entry, err = tx.appendCouponEntry(ctx, entry)
	return &entry, err
}
