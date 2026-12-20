package refundpostgres

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/coupon"
	couponpostgres "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/coupon/postgres"
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/payment"
	paymentpostgres "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/payment/postgres"
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/refund"
	"github.com/google/uuid"
)

// A coupon failure must not erase an externally completed cash refund.
func (tx *refundOperationSQLTransaction) runCouponAdjustment(ctx context.Context, current refund.Case,
	now time.Time, adjust func() (*coupon.Entry, error),
) (*coupon.Entry, error) {
	if _, err := tx.tx.ExecContext(ctx, "SAVEPOINT manual_refund_coupon"); err != nil {
		return nil, err
	}
	entry, adjustmentErr := adjust()
	if adjustmentErr != nil {
		if _, err := tx.tx.ExecContext(ctx, "ROLLBACK TO SAVEPOINT manual_refund_coupon"); err != nil {
			return nil, errors.Join(adjustmentErr, err)
		}
	}
	if _, err := tx.tx.ExecContext(ctx, "RELEASE SAVEPOINT manual_refund_coupon"); err != nil {
		return nil, err
	}
	if adjustmentErr == nil {
		return entry, nil
	}
	_, err := tx.tx.ExecContext(ctx, `
INSERT INTO xiangwan_refund_coupon_jobs(tenant_id,case_id,order_id,actor_id,next_attempt_at,created_at,updated_at)
VALUES($1,$2,$3,$4,$5,$5,$5)
ON CONFLICT(tenant_id,case_id) DO NOTHING
`, current.TenantID, current.ID, current.OrderID, current.HandledBy, now)
	return nil, err
}

type CouponReconciler struct {
	db         *sql.DB
	tenant     uuid.UUID
	generation uuid.UUID
	policy     coupon.RefundPolicyEvaluator
}

func NewCouponReconciler(db *sql.DB, tenant, generation uuid.UUID, policy coupon.RefundPolicyEvaluator) *CouponReconciler {
	return &CouponReconciler{db: db, tenant: tenant, generation: generation, policy: policy}
}

// Poll only updates this product's coupon ledger. It never calls a provider.
func (worker *CouponReconciler) Poll(ctx context.Context) error {
	rows, err := worker.db.QueryContext(ctx, `
SELECT case_id FROM xiangwan_refund_coupon_jobs
WHERE tenant_id=$1 AND completed_at IS NULL AND next_attempt_at<=clock_timestamp()
ORDER BY next_attempt_at,case_id LIMIT 10
`, worker.tenant)
	if err != nil {
		return err
	}
	var cases []uuid.UUID
	for rows.Next() {
		var id uuid.UUID
		if err = rows.Scan(&id); err != nil {
			break
		}
		cases = append(cases, id)
	}
	if err == nil {
		err = rows.Err()
	}
	_ = rows.Close()
	if err != nil {
		return err
	}
	for _, id := range cases {
		if err := worker.reconcile(ctx, id); err != nil {
			return err
		}
	}
	return nil
}

func (worker *CouponReconciler) reconcile(ctx context.Context, caseID uuid.UUID) error {
	tx, err := worker.db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelSerializable})
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	var active int64
	if err := tx.QueryRowContext(ctx, `
SELECT write_epoch FROM xiangwan_runtime_generations WHERE singleton_id=1 AND scope_key='wq-xiangwan'
AND tenant_id=$1 AND active_generation_id=$2 AND write_epoch>0 AND bootstrap_completed_at IS NOT NULL FOR SHARE
`, worker.tenant, worker.generation).Scan(&active); err != nil {
		return err
	}
	repository := NewRepository(tx)
	located, err := repository.Get(ctx, worker.tenant, caseID)
	if err != nil {
		return err
	}
	order, err := paymentpostgres.NewRepository(tx).GetOrderForUpdate(ctx, worker.tenant, located.OrderID)
	if err != nil {
		return err
	}
	current, err := repository.GetForUpdate(ctx, worker.tenant, caseID)
	if err != nil {
		return err
	}
	var actor uuid.UUID
	err = tx.QueryRowContext(ctx, `
SELECT actor_id FROM xiangwan_refund_coupon_jobs
WHERE tenant_id=$1 AND case_id=$2 AND completed_at IS NULL AND next_attempt_at<=clock_timestamp()
FOR UPDATE
`, worker.tenant, caseID).Scan(&actor)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if current.RefundStatus != refund.StatusRefunded || order.PaymentStatus != payment.OrderStatusPaidConfirmed ||
		order.ActualPaidCents == nil || current.SuccessfulRefundCents != *order.ActualPaidCents {
		return ErrRefundOperationConflict
	}
	now := time.Now().UTC().Truncate(time.Microsecond)
	adapter := &refundOperationSQLTransaction{tx: tx, coupons: couponpostgres.NewRepository(tx)}
	var completed any
	_, err = adapter.runCouponAdjustment(ctx, current, now, func() (*coupon.Entry, error) {
		entry, err := adjustRefundCoupon(ctx, adapter, order, current, actor, now, now, worker.policy)
		if err == nil {
			completed = now
		}
		return entry, err
	})
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `
UPDATE xiangwan_refund_coupon_jobs SET attempt_count=attempt_count+1,next_attempt_at=$3,
completed_at=$4,updated_at=$5 WHERE tenant_id=$1 AND case_id=$2
`, worker.tenant, caseID, now.Add(time.Minute), completed, now)
	if err != nil {
		return err
	}
	return tx.Commit()
}
