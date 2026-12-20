package xiangwanruntime

import (
	adminpostgres "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin/postgres"
	xiangwanapi "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/api"
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/refund"
	refundpostgres "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/refund/postgres"
	"context"
	"database/sql"
	"github.com/google/uuid"
	"go.uber.org/zap"
	"net/url"
	"time"
)

type refundRuntime struct {
	store        *refundpostgres.ExecutionStore
	runner       *refundExecutionRunner
	notification *xiangwanapi.WeChatRefundNotificationHandler
}

func buildRefundRuntime(db *sql.DB, c Config, pay weChatPaymentRuntimeServices, authorizer *adminpostgres.GrantAuthorizer) (refundRuntime, error) {
	policy := newRuntimeCouponRefundPolicy(c.CouponRefundPolicyVersion, c.CouponRefundDisposition)
	manualCoupons := refundpostgres.NewCouponReconciler(db, c.TenantID, c.GenerationID, policy)
	result := refundRuntime{runner: &refundExecutionRunner{db: db, tenant: c.TenantID,
		merchantGeneration: c.PaymentMerchantConfigGenerationID, manualCoupons: manualCoupons}}
	if pay.provider == nil {
		return result, nil
	}
	funding, err := newRefundFunding(db, c.TenantID, c.GenerationID, c.RefundFunding)
	if err != nil {
		return result, err
	}
	notify := c.RefundFunding.NotifyURL
	if notify == "" {
		u, err := url.Parse(c.WeChatPayNotifyURL)
		if err != nil {
			return result, ErrInvalidRuntimeServer
		}
		u.Path = "/api/v1/xiangwan/integrations/wechat-pay/refund-notifications"
		u.RawPath = ""
		notify = u.String()
	}
	store, err := adminpostgres.NewRefundExecutionStore(db, c.TenantID, c.GenerationID, authorizer, refundpostgres.ExecutionStoreConfig{TenantID: c.TenantID, MerchantConfigGenerationID: c.PaymentMerchantConfigGenerationID, AppID: c.AppID, MerchantID: c.PaymentMerchantID, NotifyURL: notify, OldFundsFlow: c.RefundFunding.OldFundsFlow}, funding, policy)
	if err != nil {
		return result, err
	}
	service, err := refund.NewExecutionService(store, pay.provider, pay.provider, funding)
	if err != nil {
		return result, err
	}
	result.store = store
	result.notification = xiangwanapi.NewWeChatRefundNotificationHandler(pay.refundDecoder, store)
	result.runner = &refundExecutionRunner{db: db, service: service, store: store, tenant: c.TenantID, merchantGeneration: c.PaymentMerchantConfigGenerationID, manualCoupons: manualCoupons}
	return result, nil
}

// A committed lease and immutable merchant refund number survive HTTP process
// restarts. One bounded loop per API instance is safe with multiple replicas.
// Disabling new approvals still permits reconciliation of accepted refunds;
// absent verified funding, queued submissions stay closed.
type refundExecutionRunner struct {
	db                         *sql.DB
	service                    *refund.ExecutionService
	store                      *refundpostgres.ExecutionStore
	manualCoupons              *refundpostgres.CouponReconciler
	tenant, merchantGeneration uuid.UUID
}

func (r *refundExecutionRunner) run(ctx context.Context) {
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	var nextHandoffSample time.Time
	for {
		if now := time.Now(); !now.Before(nextHandoffSample) && ctx.Err() == nil {
			r.logRefundHandoff(ctx)
			nextHandoffSample = now.Add(time.Minute)
		}
		r.poll(ctx)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
func (r *refundExecutionRunner) logRefundHandoff(ctx context.Context) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	var outstanding int64
	err := r.db.QueryRowContext(ctx, `SELECT count(*)
FROM xiangwan_refund_executions
WHERE tenant_id=$1 AND merchant_config_generation_id<>$2
  AND execution_status NOT IN ('SUCCESS','CLOSED')`,
		r.tenant, r.merchantGeneration).Scan(&outstanding)
	if err != nil {
		if ctx.Err() != context.Canceled {
			zap.L().Warn("xiangwan refund handoff sample unavailable")
		}
		return
	}
	if outstanding > 0 {
		zap.L().Warn("xiangwan historical merchant refunds pending",
			zap.Int64("unfinished_provider_refunds", outstanding))
	}
}

func (r *refundExecutionRunner) poll(ctx context.Context) {
	if r.manualCoupons != nil {
		manualContext, cancel := context.WithTimeout(ctx, 10*time.Second)
		err := r.manualCoupons.Poll(manualContext)
		cancel()
		if err != nil && ctx.Err() == nil {
			zap.L().Warn("xiangwan manual refund coupon reconciliation retained")
		}
	}
	if r.service == nil {
		return
	}
	readCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	rows, err := r.db.QueryContext(readCtx, `SELECT case_id, execution_status='SUCCESS' FROM xiangwan_refund_executions
WHERE tenant_id=$1
  AND ((merchant_config_generation_id=$2 AND execution_status NOT IN ('SUCCESS','CLOSED'))
       OR (execution_status='SUCCESS' AND last_error=$3))
  AND next_attempt_at<=clock_timestamp() AND (lease_expires_at IS NULL OR lease_expires_at<=clock_timestamp())
ORDER BY next_attempt_at,case_id LIMIT 10`, r.tenant, r.merchantGeneration, refundpostgres.RefundCouponAdjustmentPending)
	if err != nil {
		cancel()
		if ctx.Err() == nil {
			zap.L().Warn("xiangwan refund queue read unavailable")
		}
		return
	}
	type dueRefund struct {
		caseID     uuid.UUID
		couponOnly bool
	}
	var due []dueRefund
	for rows.Next() {
		var item dueRefund
		if err = rows.Scan(&item.caseID, &item.couponOnly); err != nil {
			break
		}
		due = append(due, item)
	}
	if err == nil {
		err = rows.Err()
	}
	_ = rows.Close()
	cancel()
	if err != nil {
		return
	}
	for _, item := range due {
		if ctx.Err() != nil {
			return
		}
		attempt, cancel := context.WithTimeout(ctx, 45*time.Second)
		var err error
		if item.couponOnly {
			err = r.store.ReconcileRefundCoupon(attempt, item.caseID)
		} else {
			err = r.service.Execute(attempt, r.tenant, item.caseID)
		}
		cancel()
		if err != nil && ctx.Err() == nil {
			zap.L().Warn("xiangwan refund execution retained for reconciliation", zap.String("case_id", item.caseID.String()))
		}
	}
}
