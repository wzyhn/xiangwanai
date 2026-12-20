package refundpostgres

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/coupon"
	couponpostgres "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/coupon/postgres"
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/payment"
	paymentpostgres "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/payment/postgres"
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/refund"
	"github.com/google/uuid"
)

const RefundCouponAdjustmentPending = "coupon_adjustment_pending"

type ExecutionStoreConfig struct {
	TenantID                   uuid.UUID
	MerchantConfigGenerationID uuid.UUID
	AppID                      string
	MerchantID                 string
	NotifyURL                  string
	OldFundsFlow               bool
}

type ApproveRefundCommand struct {
	CaseID          uuid.UUID
	OperationID     uuid.UUID
	ActorID         uuid.UUID
	IdentityLinkID  uuid.UUID
	ExpectedVersion int64
	RefundCents     int64
	OperatorNote    string
	RequestID       string
}

type ExecutionStore struct {
	db            *sql.DB
	config        ExecutionStoreConfig
	authorize     RefundOperationAuthorizer
	funding       refund.FundingPort
	couponPolicy  coupon.RefundPolicyEvaluator
	now           func() time.Time
	approvalAudit func(context.Context, *sql.Tx, refund.Execution, string) error
}

var _ refund.ExecutionStore = (*ExecutionStore)(nil)

func (store *ExecutionStore) SetApprovalAuditor(audit func(context.Context, *sql.Tx, refund.Execution, string) error) error {
	if store == nil || audit == nil || store.approvalAudit != nil {
		return refund.ErrExecutionDisabled
	}
	store.approvalAudit = audit
	return nil
}

func NewExecutionStore(db *sql.DB, config ExecutionStoreConfig, authorize RefundOperationAuthorizer,
	funding refund.FundingPort, policy coupon.RefundPolicyEvaluator) (*ExecutionStore, error) {
	probe := refund.ProviderRequest{MerchantID: config.MerchantID, OutTradeNo: "probe", TransactionID: "probe",
		OutRefundNo: "probe", TotalCents: 1, RefundCents: 1, NotifyURL: config.NotifyURL}
	if db == nil || config.TenantID == uuid.Nil || config.MerchantConfigGenerationID == uuid.Nil ||
		config.AppID == "" || len(config.AppID) > 64 || config.AppID != strings.TrimSpace(config.AppID) ||
		authorize == nil || funding == nil || refund.ValidateProviderRequest(probe) != nil {
		return nil, refund.ErrExecutionDisabled
	}
	return &ExecutionStore{db: db, config: config, authorize: authorize, funding: funding, couponPolicy: policy, now: time.Now}, nil
}

// Approve rechecks live authorization twice, around the external funding read.
// The second transaction freezes the exact Order/Case versions and approval.
// Provider calls are always outside both database transactions.
func (store *ExecutionStore) Approve(ctx context.Context, command ApproveRefundCommand) (refund.Execution, error) {
	return store.approve(ctx, command, true)
}

// ReplayApproval only recovers an existing exact receipt after new approvals are disabled.
func (store *ExecutionStore) ReplayApproval(ctx context.Context, command ApproveRefundCommand) (refund.Execution, error) {
	return store.approve(ctx, command, false)
}

func (store *ExecutionStore) approve(ctx context.Context, command ApproveRefundCommand, allowNew bool) (refund.Execution, error) {
	if store == nil || ctx == nil || command.CaseID == uuid.Nil || command.OperationID == uuid.Nil || command.OperationID.Version() != 4 || command.OperationID.Variant() != uuid.RFC4122 ||
		command.ActorID == uuid.Nil || command.IdentityLinkID == uuid.Nil || command.ExpectedVersion < 1 || command.RefundCents <= 0 ||
		command.OperatorNote != strings.TrimSpace(command.OperatorNote) || len([]rune(command.OperatorNote)) > 1000 {
		return refund.Execution{}, ErrInvalidRefundOperationCommand
	}
	if command.RequestID == "" {
		command.RequestID = command.OperationID.String()
	}
	if len(command.RequestID) > 128 || strings.ContainsAny(command.RequestID, "\r\n\x00") {
		return refund.Execution{}, ErrInvalidRefundOperationCommand
	}
	previewTx, err := store.db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelSerializable})
	if err != nil {
		return refund.Execution{}, err
	}
	defer func() { _ = previewTx.Rollback() }()
	if err = store.authorize(ctx, previewTx, command.ActorID, command.IdentityLinkID, "approve"); err != nil {
		return refund.Execution{}, err
	}
	if existing, _, loadErr := store.loadExecution(ctx, previewTx, command.CaseID, false); loadErr == nil {
		return store.replayApproval(ctx, previewTx, existing, command)
	} else if !errors.Is(loadErr, sql.ErrNoRows) {
		return refund.Execution{}, loadErr
	}
	if !allowNew {
		return refund.Execution{}, refund.ErrExecutionDisabled
	}
	current, order, err := store.lockContext(ctx, previewTx, command.CaseID)
	if err != nil {
		return refund.Execution{}, err
	}
	if !store.eligible(current, order, command, store.now()) {
		return refund.Execution{}, refund.ErrExecutionConflict
	}
	if err = store.requireMerchant(ctx, previewTx, false); err != nil {
		return refund.Execution{}, err
	}
	execution := refund.Execution{TenantID: store.config.TenantID, CaseID: current.ID, OrderID: order.ID,
		OperationID: command.OperationID, ApprovedBy: command.ActorID, IdentityLinkID: command.IdentityLinkID,
		MerchantConfigGenerationID: store.config.MerchantConfigGenerationID, ExpectedCaseVersion: command.ExpectedVersion,
		AppID: store.config.AppID, Request: refund.ProviderRequest{MerchantID: store.config.MerchantID,
			OutTradeNo: order.MerchantOrderNo, TransactionID: *order.WeChatTransactionID,
			OutRefundNo: "XWR" + strings.ReplaceAll(current.ID.String(), "-", ""),
			TotalCents:  *order.ActualPaidCents, RefundCents: command.RefundCents,
			NotifyURL: store.config.NotifyURL, Reason: "活动报名退款"}}
	if err = previewTx.Commit(); err != nil {
		return refund.Execution{}, err
	}
	evidence, err := store.funding.CheckRefundFunding(ctx, execution)
	if err != nil {
		return refund.Execution{}, refund.ErrFundingUnavailable
	}
	if evidence.Source != refund.FundingSourceWeChatDefault && (evidence.FundsFlow == "old") != store.config.OldFundsFlow {
		return refund.Execution{}, refund.ErrFundingUnavailable
	}
	if store.config.OldFundsFlow && evidence.Settlement == refund.SettlementSettled {
		execution.Request.FundsAccount = "AVAILABLE"
	}
	if err = refund.CheckFunding(evidence, execution.Request, store.now()); err != nil {
		return refund.Execution{}, err
	}
	tx, err := store.db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelSerializable})
	if err != nil {
		return refund.Execution{}, err
	}
	defer func() { _ = tx.Rollback() }()
	if err = store.authorize(ctx, tx, command.ActorID, command.IdentityLinkID, "approve"); err != nil {
		return refund.Execution{}, err
	}
	locked, paid, err := store.lockContext(ctx, tx, current.ID)
	if err != nil {
		return refund.Execution{}, err
	}
	if existing, _, loadErr := store.loadExecution(ctx, tx, command.CaseID, true); loadErr == nil {
		return store.replayApproval(ctx, tx, existing, command)
	} else if !errors.Is(loadErr, sql.ErrNoRows) {
		return refund.Execution{}, loadErr
	}
	now := store.now().UTC().Truncate(time.Microsecond)
	if !store.eligible(locked, paid, command, now) || paid.Version != order.Version {
		return refund.Execution{}, refund.ErrExecutionConflict
	}
	if err = refund.CheckFunding(evidence, execution.Request, store.now().UTC()); err != nil {
		return refund.Execution{}, err
	}
	if err = store.requireMerchant(ctx, tx, false); err != nil {
		return refund.Execution{}, err
	}
	execution.ApprovedAt = now
	requestJSON, err := json.Marshal(execution.Request)
	if err != nil {
		return refund.Execution{}, err
	}
	fundingJSON, err := json.Marshal(evidence)
	if err != nil {
		return refund.Execution{}, err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO xiangwan_refund_executions
 (tenant_id,case_id,order_id,operation_id,approved_by,identity_link_id,merchant_config_generation_id,
 expected_case_version,app_id,merchant_id,out_refund_no,refund_cents,request_snapshot,funding_snapshot,
 operator_note,approved_at,next_attempt_at,updated_at)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$16,$16)`, execution.TenantID,
		execution.CaseID, execution.OrderID, execution.OperationID, execution.ApprovedBy, execution.IdentityLinkID,
		execution.MerchantConfigGenerationID, execution.ExpectedCaseVersion, execution.AppID, execution.Request.MerchantID,
		execution.Request.OutRefundNo, execution.Request.RefundCents, requestJSON, fundingJSON, command.OperatorNote, now)
	if err != nil {
		return refund.Execution{}, err
	}
	updated, _, err := refund.StartProcessing(locked, refund.StartProcessingCommand{HandledBy: command.ActorID, OperatorNote: command.OperatorNote, At: now})
	if err != nil {
		return refund.Execution{}, err
	}
	if err = store.recordCase(ctx, tx, locked, updated, command.OperationID.String(), now); err != nil {
		return refund.Execution{}, err
	}
	if store.approvalAudit != nil {
		if err = store.approvalAudit(ctx, tx, execution, command.RequestID); err != nil {
			return refund.Execution{}, err
		}
	}
	if err = tx.Commit(); err != nil {
		return refund.Execution{}, err
	}
	return execution, nil
}

func (store *ExecutionStore) replayApproval(ctx context.Context, tx *sql.Tx, existing refund.Execution, command ApproveRefundCommand) (refund.Execution, error) {
	var note string
	if err := tx.QueryRowContext(ctx, `SELECT operator_note FROM xiangwan_refund_executions WHERE tenant_id=$1 AND case_id=$2`, store.config.TenantID, command.CaseID).Scan(&note); err != nil {
		return refund.Execution{}, err
	}
	if existing.OperationID != command.OperationID || existing.ApprovedBy != command.ActorID ||
		existing.IdentityLinkID != command.IdentityLinkID || existing.ExpectedCaseVersion != command.ExpectedVersion ||
		existing.Request.RefundCents != command.RefundCents || note != command.OperatorNote {
		return refund.Execution{}, refund.ErrExecutionConflict
	}
	if err := tx.Commit(); err != nil {
		return refund.Execution{}, err
	}
	return existing, nil
}

func (store *ExecutionStore) eligible(current refund.Case, order payment.Order, command ApproveRefundCommand, now time.Time) bool {
	return current.RefundStatus == refund.StatusPendingManual && current.Version == 1 && current.Version == command.ExpectedVersion &&
		current.OrderID == order.ID && current.TenantID == store.config.TenantID && current.RequestedRefundCents >= command.RefundCents &&
		order.PaymentStatus == payment.OrderStatusPaidConfirmed && order.ActualPaidCents != nil && *order.ActualPaidCents >= command.RefundCents &&
		order.PaidAt != nil && !order.PaidAt.After(now) && now.Sub(*order.PaidAt) <= 365*24*time.Hour &&
		order.WeChatTransactionID != nil && order.MerchantConfigGenerationID == store.config.MerchantConfigGenerationID &&
		order.PaymentAppID == store.config.AppID && order.PaymentMerchantID == store.config.MerchantID
}

func (store *ExecutionStore) requireMerchant(ctx context.Context, tx *sql.Tx, delivery bool) error {
	var status string
	err := tx.QueryRowContext(ctx, `SELECT status FROM xiangwan_payment_merchant_config_generations
 WHERE tenant_id=$1 AND id=$2 AND payment_app_id=$3 AND payment_merchant_id=$4 FOR SHARE`,
		store.config.TenantID, store.config.MerchantConfigGenerationID, store.config.AppID, store.config.MerchantID).Scan(&status)
	if err != nil || (status != "active" && !(delivery && status == "draining")) {
		return refund.ErrExecutionDisabled
	}
	return nil
}

func (store *ExecutionStore) lockContext(ctx context.Context, tx *sql.Tx, caseID uuid.UUID) (refund.Case, payment.Order, error) {
	repository := NewRepository(tx)
	located, err := repository.Get(ctx, store.config.TenantID, caseID)
	if err != nil {
		return refund.Case{}, payment.Order{}, err
	}
	order, err := paymentpostgres.NewRepository(tx).GetOrderForUpdate(ctx, store.config.TenantID, located.OrderID)
	if err != nil {
		return refund.Case{}, payment.Order{}, err
	}
	current, err := repository.GetForUpdate(ctx, store.config.TenantID, caseID)
	return current, order, err
}

func (store *ExecutionStore) loadExecution(ctx context.Context, tx *sql.Tx, caseID uuid.UUID, lock bool) (refund.Execution, string, error) {
	query := `SELECT tenant_id,case_id,order_id,operation_id,approved_by,identity_link_id,merchant_config_generation_id,
 expected_case_version,app_id,request_snapshot,approved_at,attempt_count,owner_token,lease_expires_at,
 execution_status,provider_refund_id FROM xiangwan_refund_executions WHERE tenant_id=$1 AND case_id=$2`
	if lock {
		query += " FOR UPDATE"
	}
	var value refund.Execution
	var raw []byte
	var token uuid.NullUUID
	var expiry sql.NullTime
	var status string
	var providerID sql.NullString
	err := tx.QueryRowContext(ctx, query, store.config.TenantID, caseID).Scan(&value.TenantID, &value.CaseID, &value.OrderID,
		&value.OperationID, &value.ApprovedBy, &value.IdentityLinkID, &value.MerchantConfigGenerationID,
		&value.ExpectedCaseVersion, &value.AppID, &raw, &value.ApprovedAt, &value.AttemptCount, &token, &expiry, &status, &providerID)
	if err != nil {
		return refund.Execution{}, "", err
	}
	if err = json.Unmarshal(raw, &value.Request); err != nil {
		return refund.Execution{}, "", err
	}
	if token.Valid {
		value.OwnerToken = token.UUID
	}
	if expiry.Valid {
		value.LeaseExpiresAt = expiry.Time
	}
	value.HasProviderRefund = providerID.Valid
	if value.MerchantConfigGenerationID != store.config.MerchantConfigGenerationID || value.AppID != store.config.AppID ||
		value.Request.MerchantID != store.config.MerchantID || refund.ValidateProviderRequest(value.Request) != nil {
		return refund.Execution{}, "", refund.ErrExecutionConflict
	}
	return value, status, nil
}

func (store *ExecutionStore) AcquireRefundExecution(ctx context.Context, tenantID, caseID uuid.UUID, now time.Time) (refund.Execution, error) {
	if tenantID != store.config.TenantID || caseID == uuid.Nil || now.IsZero() {
		return refund.Execution{}, refund.ErrExecutionConflict
	}
	tx, err := store.db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelSerializable})
	if err != nil {
		return refund.Execution{}, err
	}
	defer func() { _ = tx.Rollback() }()
	current, _, err := store.lockContext(ctx, tx, caseID)
	if err != nil {
		return refund.Execution{}, err
	}
	execution, status, err := store.loadExecution(ctx, tx, caseID, true)
	if err != nil {
		return refund.Execution{}, err
	}
	if status == "SUCCESS" || status == "CLOSED" || current.RefundStatus != refund.StatusProcessing ||
		(execution.OwnerToken != uuid.Nil && execution.LeaseExpiresAt.After(now)) {
		return refund.Execution{}, refund.ErrExecutionNotDue
	}
	execution.OwnerToken = uuid.New()
	execution.LeaseExpiresAt = now.Add(refund.ExecutionLeaseDuration)
	result, err := tx.ExecContext(ctx, `UPDATE xiangwan_refund_executions SET owner_token=$3,lease_expires_at=$4,updated_at=$5
 WHERE tenant_id=$1 AND case_id=$2 AND next_attempt_at<=$5`, tenantID, caseID, execution.OwnerToken, execution.LeaseExpiresAt, now)
	if err != nil {
		return refund.Execution{}, err
	}
	count, err := result.RowsAffected()
	if err != nil {
		return refund.Execution{}, err
	}
	if count != 1 {
		return refund.Execution{}, refund.ErrExecutionNotDue
	}
	if err = tx.Commit(); err != nil {
		return refund.Execution{}, err
	}
	return execution, nil
}

func (store *ExecutionStore) MarkRefundSubmission(ctx context.Context, execution refund.Execution, now time.Time) error {
	tx, err := store.db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelSerializable})
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	current, _, err := store.lockContext(ctx, tx, execution.CaseID)
	if err != nil {
		return err
	}
	locked, status, err := store.loadExecution(ctx, tx, execution.CaseID, true)
	if err != nil {
		return err
	}
	if !ownedExecution(locked, execution, now) || current.RefundStatus != refund.StatusProcessing || locked.HasProviderRefund ||
		status == "SUCCESS" || status == "CLOSED" || locked.AttemptCount != execution.AttemptCount {
		return refund.ErrExecutionConflict
	}
	if err = store.requireMerchant(ctx, tx, true); err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `UPDATE xiangwan_refund_executions SET attempt_count=attempt_count+1,execution_status='unknown',updated_at=$3
 WHERE tenant_id=$1 AND case_id=$2`, execution.TenantID, execution.CaseID, now)
	if err != nil {
		return err
	}
	return tx.Commit()
}

func ownedExecution(locked, expected refund.Execution, now time.Time) bool {
	return locked.TenantID == expected.TenantID && locked.CaseID == expected.CaseID && locked.OperationID == expected.OperationID &&
		locked.Request == expected.Request && expected.OwnerToken != uuid.Nil && locked.OwnerToken == expected.OwnerToken && locked.LeaseExpiresAt.After(now)
}

func (store *ExecutionStore) DeferRefundExecution(ctx context.Context, execution refund.Execution, reason string, now time.Time) error {
	if execution.TenantID != store.config.TenantID || execution.CaseID == uuid.Nil || execution.OwnerToken == uuid.Nil ||
		len(reason) > 64 || strings.TrimSpace(reason) == "" || now.IsZero() {
		return refund.ErrExecutionConflict
	}
	result, err := store.db.ExecContext(ctx, `UPDATE xiangwan_refund_executions SET owner_token=NULL,lease_expires_at=NULL,
 next_attempt_at=$4,last_error=$5,updated_at=$3 WHERE tenant_id=$1 AND case_id=$2 AND owner_token=$6
 AND lease_expires_at>$3 AND execution_status NOT IN ('SUCCESS','CLOSED')`, execution.TenantID, execution.CaseID, now,
		now.Add(refund.ExecutionRetryDelay), reason, execution.OwnerToken)
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if count != 1 {
		return refund.ErrExecutionConflict
	}
	return nil
}

func (store *ExecutionStore) RecordRefundResult(ctx context.Context, execution refund.Execution, result refund.ProviderResult, now time.Time) error {
	if refund.ValidateProviderResult(result, execution.Request) != nil {
		return refund.ErrInvalidProviderRefund
	}
	raw, err := json.Marshal(result)
	if err != nil {
		return err
	}
	digest := sha256.Sum256(raw)
	return store.observe(ctx, execution.CaseID, &execution, result, "provider_response", execution.OwnerToken.String(), hex.EncodeToString(digest[:]), now)
}

func (store *ExecutionStore) ProcessVerifiedNotification(ctx context.Context, notification refund.VerifiedNotification) error {
	now := store.now().UTC()
	if refund.ValidateVerifiedNotification(notification) != nil || notification.CreatedAt.After(now) {
		return refund.ErrInvalidProviderRefund
	}
	var caseID uuid.UUID
	err := store.db.QueryRowContext(ctx, `SELECT case_id FROM xiangwan_refund_executions WHERE tenant_id=$1 AND merchant_id=$2 AND out_refund_no=$3`,
		store.config.TenantID, notification.Refund.MerchantID, notification.Refund.OutRefundNo).Scan(&caseID)
	if err != nil {
		return err
	}
	return store.observe(ctx, caseID, nil, notification.Refund, "notification", notification.NotificationID, notification.PayloadDigest, now)
}

func (store *ExecutionStore) observe(ctx context.Context, caseID uuid.UUID, owner *refund.Execution, result refund.ProviderResult,
	source, key, digest string, now time.Time) error {
	if now.IsZero() || (result.SuccessAt != nil && result.SuccessAt.After(now)) {
		return refund.ErrInvalidProviderRefund
	}
	// Verify against the full-precision clock first, then persist matching
	// microsecond facts. PostgreSQL rounding must not put an event after its
	// recorded_at or make fresh funding/notification times appear future-dated.
	now = now.UTC().Truncate(time.Microsecond)
	if result.SuccessAt != nil {
		at := result.SuccessAt.UTC().Truncate(time.Microsecond)
		result.SuccessAt = &at
	}
	tx, err := store.db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelSerializable})
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	current, order, err := store.lockContext(ctx, tx, caseID)
	if err != nil {
		return err
	}
	execution, status, err := store.loadExecution(ctx, tx, caseID, true)
	if err != nil {
		return err
	}
	if refund.ValidateProviderResult(result, execution.Request) != nil {
		return refund.ErrInvalidProviderRefund
	}
	var existingCase uuid.UUID
	var existingDigest string
	err = tx.QueryRowContext(ctx, `SELECT case_id,payload_digest FROM xiangwan_refund_provider_observations
 WHERE tenant_id=$1 AND source=$2 AND source_key=$3`, store.config.TenantID, source, key).Scan(&existingCase, &existingDigest)
	if err == nil {
		if existingCase != caseID || existingDigest != digest {
			return refund.ErrExecutionConflict
		}
		return tx.Commit()
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	// A late leased query may follow a callback. Preserve the callback's
	// terminal result; no old owner can overwrite it or start another refund.
	if owner != nil && !ownedExecution(execution, *owner, now) {
		if status == "SUCCESS" || status == "CLOSED" {
			return tx.Commit()
		}
		return refund.ErrExecutionConflict
	}
	if status == "SUCCESS" || status == "CLOSED" {
		if status != string(result.Status) || (status == "SUCCESS" &&
			(current.SuccessfulRefundCents != result.RefundCents || current.ExternalRefundID == nil || *current.ExternalRefundID != result.RefundID)) {
			return refund.ErrExecutionConflict
		}
	} else if status == "ABNORMAL" && result.Status == refund.ProviderProcessing {
		return tx.Commit()
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO xiangwan_refund_provider_observations
 (tenant_id,case_id,source,source_key,payload_digest,status,refund_id,refund_cents,total_cents,success_at,observed_at)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, store.config.TenantID, caseID, source, key, digest, string(result.Status),
		result.RefundID, result.RefundCents, result.TotalCents, result.SuccessAt, now)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `UPDATE xiangwan_refund_executions SET execution_status=$3,provider_refund_id=$4,
 success_at=$5,owner_token=NULL,lease_expires_at=NULL,
 next_attempt_at=CASE WHEN last_error=$8 THEN next_attempt_at ELSE $6 END,
 last_error=CASE WHEN last_error=$8 THEN last_error ELSE NULL END,updated_at=$7
 WHERE tenant_id=$1 AND case_id=$2`, store.config.TenantID, caseID, string(result.Status), result.RefundID, result.SuccessAt, now.Add(refund.ExecutionRetryDelay), now, RefundCouponAdjustmentPending)
	if err != nil {
		return err
	}
	if status != "SUCCESS" && status != "CLOSED" {
		var updated refund.Case
		var changed bool
		switch result.Status {
		case refund.ProviderSuccess:
			updated, changed, err = refund.CompleteApproved(current, refund.CompleteCommand{HandledBy: execution.ApprovedBy,
				ExternalRefundID: result.RefundID, EvidenceReference: "wechat-refund:" + execution.Request.OutRefundNo,
				OperatorNote: "微信原路退款成功", At: now}, result.RefundCents)
		case refund.ProviderClosed:
			updated, changed, err = refund.Fail(current, refund.ResolveFailureCommand{HandledBy: execution.ApprovedBy,
				FailureReason: "微信退款已关闭", OperatorNote: "需财务核对微信商户平台", At: now})
		}
		if err != nil {
			return err
		}
		if changed {
			if err = store.recordCase(ctx, tx, current, updated, "wechat:"+string(result.Status)+":"+execution.OperationID.String(), now); err != nil {
				return err
			}
			if result.Status == refund.ProviderSuccess && order.DiscountCents > 0 &&
				order.ActualPaidCents != nil && result.RefundCents == *order.ActualPaidCents {
				if err := store.tryRefundCouponAdjustment(ctx, tx, order, updated, execution.ApprovedBy, now); err != nil {
					return err
				}
			}
		}
	}
	return tx.Commit()
}

func (store *ExecutionStore) recordCase(ctx context.Context, tx *sql.Tx, before, after refund.Case, key string, now time.Time) error {
	repository := NewRepository(tx)
	updated, err := repository.Update(ctx, after, before.Version)
	if err != nil {
		return err
	}
	event, err := refund.NewEvent(before, updated, key, now)
	if err != nil {
		return err
	}
	_, err = repository.CreateEvent(ctx, event)
	return err
}

// ReconcileRefundCoupon completes local bookkeeping after a recorded provider
// success. It never calls the refund provider or modifies the cash result.
func (store *ExecutionStore) ReconcileRefundCoupon(ctx context.Context, caseID uuid.UUID) error {
	now := store.now().UTC()
	tx, err := store.db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelSerializable})
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	current, order, err := store.lockContext(ctx, tx, caseID)
	if err != nil {
		return err
	}
	execution, status, err := store.loadExecution(ctx, tx, caseID, true)
	if err != nil {
		return err
	}
	if status != "SUCCESS" || current.RefundStatus != refund.StatusRefunded ||
		order.ActualPaidCents == nil || current.SuccessfulRefundCents != *order.ActualPaidCents {
		return refund.ErrExecutionConflict
	}
	var due bool
	if err = tx.QueryRowContext(ctx, `SELECT coalesce(last_error=$3, false) AND next_attempt_at <= $4
FROM xiangwan_refund_executions WHERE tenant_id=$1 AND case_id=$2`,
		store.config.TenantID, caseID, RefundCouponAdjustmentPending, now).Scan(&due); err != nil || !due {
		return err
	}
	if err := store.tryRefundCouponAdjustment(ctx, tx, order, current, execution.ApprovedBy, now); err != nil {
		return err
	}
	return tx.Commit()
}

func (store *ExecutionStore) tryRefundCouponAdjustment(
	ctx context.Context, tx *sql.Tx, order payment.Order, current refund.Case, actorID uuid.UUID, now time.Time,
) error {
	if _, err := tx.ExecContext(ctx, "SAVEPOINT refund_coupon_adjustment"); err != nil {
		return err
	}
	var marker any
	if err := store.adjustCoupon(ctx, tx, order, current, actorID, now); err != nil {
		if _, rollbackErr := tx.ExecContext(ctx, "ROLLBACK TO SAVEPOINT refund_coupon_adjustment"); rollbackErr != nil {
			return errors.Join(err, rollbackErr)
		}
		marker = RefundCouponAdjustmentPending
	}
	if _, err := tx.ExecContext(ctx, "RELEASE SAVEPOINT refund_coupon_adjustment"); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, `UPDATE xiangwan_refund_executions
SET last_error=$3,next_attempt_at=$4,updated_at=greatest(updated_at,$5)
WHERE tenant_id=$1 AND case_id=$2`,
		store.config.TenantID, current.ID, marker, now.Add(time.Minute), now)
	return err
}

func (store *ExecutionStore) adjustCoupon(ctx context.Context, tx *sql.Tx, order payment.Order, current refund.Case, actorID uuid.UUID, now time.Time) error {
	adapter := &refundOperationSQLTransaction{tx: tx, coupons: couponpostgres.NewRepository(tx)}
	_, err := adjustRefundCoupon(ctx, adapter, order, current, actorID, now, now, store.couponPolicy)
	return err
}

func (store *ExecutionStore) ApprovalUnavailableReason(ctx context.Context, tx *sql.Tx, caseID uuid.UUID) (string, error) {
	current, err := NewRepository(tx).Get(ctx, store.config.TenantID, caseID)
	if err != nil {
		return "", err
	}
	order, err := paymentpostgres.NewRepository(tx).GetOrder(ctx, store.config.TenantID, current.OrderID)
	if err != nil {
		return "", err
	}
	switch {
	case order.MerchantConfigGenerationID != store.config.MerchantConfigGenerationID ||
		order.PaymentMerchantID != store.config.MerchantID || order.PaymentAppID != store.config.AppID:
		return "这笔订单属于原支付商户，请在原商户办理退款并登记结果。", nil
	case current.RefundStatus != refund.StatusPendingManual || current.Version != 1:
		return "这笔退款已进入处理流程，请核对现有记录后继续办理。", nil
	case order.PaidAt == nil || order.PaidAt.After(store.now()) || store.now().Sub(*order.PaidAt) > 365*24*time.Hour:
		return "原订单支付时间不符合微信原路退款条件，请联系财务处理。", nil
	}
	command := ApproveRefundCommand{ExpectedVersion: current.Version, RefundCents: current.RequestedRefundCents}
	if !store.eligible(current, order, command, store.now()) {
		return "原付款尚未满足自动退款条件，请核对原订单。", nil
	}
	if err := store.requireMerchant(ctx, tx, false); err != nil {
		if errors.Is(err, refund.ErrExecutionDisabled) {
			return "原商户当前未开放新的自动退款，请联系财务处理。", nil
		}
		return "", err
	}
	return "", nil
}
