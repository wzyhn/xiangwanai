package refund

import (
	"context"
	"errors"
	"time"

	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/payment"
	"github.com/google/uuid"
)

const ExecutionLeaseDuration = time.Minute
const ExecutionRetryDelay = time.Minute

var (
	ErrExecutionConflict = errors.New("xiangwan refund execution conflict")
	ErrExecutionNotDue   = errors.New("xiangwan refund execution not due")
	ErrExecutionDisabled = errors.New("xiangwan automatic refund unavailable")
)

// Execution is a durable, immutable approval plus a leased delivery attempt.
// Every retry retains the same OutRefundNo and amount. AttemptCount counts
// journaled refund submissions, not lease acquisitions or funding checks.
type Execution struct {
	TenantID                   uuid.UUID
	CaseID                     uuid.UUID
	OrderID                    uuid.UUID
	OperationID                uuid.UUID
	ApprovedBy                 uuid.UUID
	IdentityLinkID             uuid.UUID
	MerchantConfigGenerationID uuid.UUID
	ExpectedCaseVersion        int64
	AppID                      string
	Request                    ProviderRequest
	ApprovedAt                 time.Time
	AttemptCount               int64
	HasProviderRefund          bool
	OwnerToken                 uuid.UUID
	LeaseExpiresAt             time.Time
}

type FundingPort interface {
	CheckRefundFunding(context.Context, Execution) (FundingEvidence, error)
}

// ExecutionStore acquires a PostgreSQL lease in a committed transaction.
// MarkRefundSubmission durably increments AttemptCount before refund I/O.
// Finish methods compare the owner
// token, preserve newer callback results, and atomically apply any SUCCESS with
// the Refund event and full-cash Coupon adjustment. No network I/O occurs in
// these transactions. A stale worker cannot overwrite a callback or new lease.
type ExecutionStore interface {
	AcquireRefundExecution(context.Context, uuid.UUID, uuid.UUID, time.Time) (Execution, error)
	MarkRefundSubmission(context.Context, Execution, time.Time) error
	RecordRefundResult(context.Context, Execution, ProviderResult, time.Time) error
	DeferRefundExecution(context.Context, Execution, string, time.Time) error
}

type ExecutionService struct {
	store    ExecutionStore
	provider ProviderPort
	payments payment.PaymentQueryProviderPort
	funding  FundingPort
	now      func() time.Time
}

func NewExecutionService(store ExecutionStore, provider ProviderPort,
	payments payment.PaymentQueryProviderPort, funding FundingPort) (*ExecutionService, error) {
	if store == nil || provider == nil || payments == nil || funding == nil {
		return nil, ErrExecutionDisabled
	}
	return &ExecutionService{store: store, provider: provider, payments: payments, funding: funding, now: time.Now}, nil
}

func (service *ExecutionService) Execute(ctx context.Context, tenantID, caseID uuid.UUID) error {
	if service == nil || ctx == nil || tenantID == uuid.Nil || caseID == uuid.Nil {
		return ErrInvalidProviderRefund
	}
	execution, err := service.store.AcquireRefundExecution(ctx, tenantID, caseID, service.now().UTC())
	if err != nil {
		return err
	}
	if !validExecution(execution, tenantID, caseID, service.now().UTC()) {
		return ErrExecutionConflict
	}
	// Never create a new refund number after uncertainty. Query first on every
	// recovery, including a crash immediately before/after the HTTP request.
	if execution.AttemptCount > 0 || execution.HasProviderRefund {
		result, queryErr := service.provider.QueryRefund(ctx, execution.Request)
		if queryErr == nil {
			return service.record(ctx, execution, result)
		}
		if !errors.Is(queryErr, ErrProviderRefundNotFound) {
			return service.deferAttempt(ctx, execution, "query_unavailable")
		}
		if execution.HasProviderRefund {
			return service.deferAttempt(ctx, execution, "accepted_refund_not_found")
		}
	}
	// The payment must be verified again before a new submission; cached paid
	// timestamps do not prove either present provider state or settlement.
	query := payment.ProviderPaymentQueryRequest{
		AppID: execution.AppID, MerchantID: execution.Request.MerchantID,
		OutTradeNo: execution.Request.OutTradeNo, AmountCents: execution.Request.TotalCents,
		Currency: Currency,
	}
	paid, err := service.payments.QueryPaymentByOutTradeNo(ctx, query)
	if err != nil || payment.ValidateProviderPaymentQueryResult(paid, query) != nil ||
		paid.TradeState != payment.ProviderTradeStateSuccess ||
		paid.TransactionID != execution.Request.TransactionID || paid.SuccessAt == nil ||
		paid.SuccessAt.After(service.now()) || service.now().Sub(*paid.SuccessAt) > 365*24*time.Hour {
		return service.deferAttempt(ctx, execution, "payment_not_eligible")
	}
	evidence, err := service.funding.CheckRefundFunding(ctx, execution)
	if err != nil {
		return service.deferAttempt(ctx, execution, "funding_unavailable")
	}
	err = CheckFunding(evidence, execution.Request, service.now().UTC())
	if errors.Is(err, ErrInsufficientFunds) {
		return service.deferAttempt(ctx, execution, "insufficient_funds")
	}
	if err != nil {
		return service.deferAttempt(ctx, execution, "funding_unavailable")
	}
	// Reserve enough lease time for the bounded provider request. The store's
	// ownership fence protects local writes; stable OutRefundNo protects money
	// movement even if the process stalls after this check.
	if service.now().Add(35 * time.Second).After(execution.LeaseExpiresAt) {
		return service.deferAttempt(ctx, execution, "lease_expiring")
	}
	if err := service.store.MarkRefundSubmission(ctx, execution, service.now().UTC()); err != nil {
		return err
	}
	result, err := service.provider.CreateRefund(ctx, execution.Request)
	if err != nil {
		// Even a rejected response is reconciled before another submission.
		// The next attempt queries this SAME merchant refund number first.
		class, code := payment.ProviderFailureMetadata(err)
		if class == payment.ProviderFailureRejected && code == "NOT_ENOUGH" {
			return service.deferAttempt(ctx, execution, "insufficient_funds")
		}
		return service.deferAttempt(ctx, execution, "submission_unconfirmed")
	}
	return service.record(ctx, execution, result)
}

func (service *ExecutionService) record(ctx context.Context, execution Execution, result ProviderResult) error {
	if ValidateProviderResult(result, execution.Request) != nil ||
		(result.SuccessAt != nil && result.SuccessAt.After(service.now())) {
		return service.deferAttempt(ctx, execution, "invalid_provider_result")
	}
	return service.store.RecordRefundResult(ctx, execution, result, service.now().UTC())
}

func (service *ExecutionService) deferAttempt(ctx context.Context, execution Execution, reason string) error {
	return service.store.DeferRefundExecution(ctx, execution, reason, service.now().UTC())
}

func validExecution(value Execution, tenantID, caseID uuid.UUID, now time.Time) bool {
	return value.TenantID == tenantID && value.CaseID == caseID &&
		value.OrderID != uuid.Nil && value.OperationID != uuid.Nil && value.ApprovedBy != uuid.Nil &&
		value.IdentityLinkID != uuid.Nil && value.MerchantConfigGenerationID != uuid.Nil &&
		value.ExpectedCaseVersion > 0 && value.AppID != "" &&
		!value.ApprovedAt.IsZero() && !value.ApprovedAt.After(now) &&
		value.AttemptCount >= 0 && value.OwnerToken != uuid.Nil &&
		value.LeaseExpiresAt.After(now) && ValidateProviderRequest(value.Request) == nil
}
