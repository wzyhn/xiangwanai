package postgres

import (
	admin "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/admin"
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/refund"
	refundpostgres "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/refund/postgres"
	"github.com/wzyhn/xiangwanai/internal/pkg/requestctx"
	"context"
	"database/sql"
	"errors"
	"github.com/google/uuid"
	"strconv"
)

type AutomaticRefunds struct {
	catalog   *Catalog
	store     *refundpostgres.ExecutionStore
	available bool
}

func NewAutomaticRefunds(catalog *Catalog, store *refundpostgres.ExecutionStore, available bool) (*AutomaticRefunds, error) {
	if catalog == nil || available && store == nil {
		return nil, admin.ErrInvalidAdminConfiguration
	}
	return &AutomaticRefunds{catalog, store, available}, nil
}
func (s *AutomaticRefunds) GetAutomaticRefund(ctx context.Context, p admin.Principal, id uuid.UUID) (admin.AutomaticRefundStatus, error) {
	result := admin.AutomaticRefundStatus{Available: s != nil && s.available}
	if !result.Available {
		result.UnavailableReason = "自动退款尚未启用，请在原支付商户办理后登记结果。"
	}
	if s == nil || s.catalog == nil || !s.catalog.valid(ctx) || id == uuid.Nil {
		return result, admin.ErrInvalidCatalogRequest
	}
	tx, err := s.catalog.beginAuthorizedFinanceRead(ctx, p)
	if err != nil {
		return result, err
	}
	defer func() { _ = tx.Rollback() }()
	var exists bool
	if err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM xiangwan_refund_cases WHERE tenant_id=$1 AND id=$2)`, s.catalog.tenantID, id).Scan(&exists); err != nil {
		return result, err
	}
	if !exists {
		return result, admin.ErrTargetNotFound
	}
	item, err := readAutomaticRefund(ctx, tx, s.catalog.tenantID, id)
	if err == nil {
		result.Execution = &item
	} else if !errors.Is(err, sql.ErrNoRows) {
		return result, err
	}
	if result.Available && result.Execution == nil {
		reason, eligibilityErr := s.store.ApprovalUnavailableReason(ctx, tx, id)
		if eligibilityErr != nil {
			return result, eligibilityErr
		}
		result.Available = reason == ""
		result.UnavailableReason = reason
	}
	requestID := requestctx.RequestID(ctx)
	if requestID == "" {
		requestID = uuid.NewString()
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO xiangwan_admin_audit_events(id,tenant_id,actor_id,action_code,target_type,target_id,request_id,details,occurred_at,created_at) VALUES($1,$2,$3,'refund.automatic_status_read','refund_case',$4,$5,jsonb_build_object('identity_link_id',$6::text),$7,$7)`, uuid.New(), s.catalog.tenantID, p.PrincipalID, id, requestID, p.IdentityLinkID.String(), s.catalog.now().UTC())
	if err != nil {
		return result, err
	}
	return result, tx.Commit()
}
func readAutomaticRefund(ctx context.Context, tx *sql.Tx, tenant, id uuid.UUID) (admin.AutomaticRefundExecution, error) {
	var item admin.AutomaticRefundExecution
	var amount int64
	err := tx.QueryRowContext(ctx, `SELECT execution_status,out_refund_no,refund_cents,attempt_count,COALESCE(last_error,''),updated_at FROM xiangwan_refund_executions WHERE tenant_id=$1 AND case_id=$2`, tenant, id).Scan(&item.Status, &item.OutRefundNo, &amount, &item.AttemptCount, &item.LastError, &item.UpdatedAt)
	item.RefundCents = strconv.FormatInt(amount, 10)
	return item, err
}
func (s *AutomaticRefunds) ApproveAutomaticRefund(ctx context.Context, c admin.AutomaticRefundApproval) (result admin.AutomaticRefundExecution, resultErr error) {
	defer func() {
		if s != nil && s.catalog != nil {
			resultErr = s.catalog.auditRejectedCommand(ctx, c.ActorID, c.IdentityLinkID, c.OperationID, "refund.automatic_approve", "refund_case", c.CaseID, c.RequestID, resultErr)
		}
	}()
	if s == nil || s.catalog == nil || s.store == nil {
		return result, refund.ErrExecutionDisabled
	}
	command := refundpostgres.ApproveRefundCommand{CaseID: c.CaseID, OperationID: c.OperationID, ActorID: c.ActorID,
		IdentityLinkID: c.IdentityLinkID, ExpectedVersion: c.ExpectedVersion, RefundCents: c.RefundCents, OperatorNote: c.OperatorNote, RequestID: c.RequestID}
	approve := s.store.Approve
	if !s.available {
		approve = s.store.ReplayApproval
	}
	execution, err := approve(ctx, command)
	if err != nil {
		return result, err
	}
	// Return the immutable approval receipt. Query/callback may already have
	// advanced delivery; GET is the separate current-state projection.
	return admin.AutomaticRefundExecution{Status: "queued", OutRefundNo: execution.Request.OutRefundNo, RefundCents: strconv.FormatInt(execution.Request.RefundCents, 10), UpdatedAt: execution.ApprovedAt}, nil
}
