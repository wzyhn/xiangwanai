package refund

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/payment"
	"github.com/google/uuid"
)

type executionFixture struct {
	execution                                     Execution
	result                                        ProviderResult
	queryError                                    error
	createError                                   error
	paid                                          payment.ProviderPaymentQueryResult
	funds                                         FundingEvidence
	fundsError                                    error
	acquireError                                  error
	finishError                                   error
	journalError                                  error
	journaled                                     int
	queries, creates, payments, funding, recorded int
	deferred                                      string
}

func newExecutionFixture(now time.Time) *executionFixture {
	r := providerRequestFixture()
	paidAt := now.Add(-time.Hour)
	f := &executionFixture{execution: Execution{TenantID: uuid.New(), CaseID: uuid.New(), OrderID: uuid.New(),
		OperationID: uuid.New(), ApprovedBy: uuid.New(), IdentityLinkID: uuid.New(), MerchantConfigGenerationID: uuid.New(),
		ExpectedCaseVersion: 1, AppID: "wxXiangwan123", Request: r, ApprovedAt: now.Add(-time.Minute), AttemptCount: 0,
		OwnerToken: uuid.New(), LeaseExpiresAt: now.Add(ExecutionLeaseDuration)}, result: providerResultFixture(r)}
	f.paid = payment.ProviderPaymentQueryResult{AppID: f.execution.AppID, MerchantID: r.MerchantID, OutTradeNo: r.OutTradeNo,
		TransactionID: r.TransactionID, TradeType: "JSAPI", TradeState: payment.ProviderTradeStateSuccess,
		AmountCents: r.TotalCents, Currency: Currency, SuccessAt: &paidAt}
	f.funds = FundingEvidence{MerchantID: r.MerchantID, OutTradeNo: r.OutTradeNo, FundsFlow: "new", Settlement: SettlementSettled,
		AvailableCents: r.RefundCents, ObservedAt: now, EvidenceReference: "trusted-funds-1"}
	return f
}

func (f *executionFixture) AcquireRefundExecution(context.Context, uuid.UUID, uuid.UUID, time.Time) (Execution, error) {
	return f.execution, f.acquireError
}
func (f *executionFixture) MarkRefundSubmission(context.Context, Execution, time.Time) error {
	f.journaled++
	return f.journalError
}
func (f *executionFixture) RecordRefundResult(_ context.Context, e Execution, r ProviderResult, _ time.Time) error {
	if e.OwnerToken != f.execution.OwnerToken || ValidateProviderResult(r, e.Request) != nil {
		return ErrExecutionConflict
	}
	f.recorded++
	return f.finishError
}
func (f *executionFixture) DeferRefundExecution(_ context.Context, _ Execution, reason string, _ time.Time) error {
	f.deferred = reason
	return f.finishError
}
func (f *executionFixture) QueryRefund(_ context.Context, r ProviderRequest) (ProviderResult, error) {
	f.queries++
	if r != f.execution.Request {
		return ProviderResult{}, ErrExecutionConflict
	}
	return f.result, f.queryError
}
func (f *executionFixture) CreateRefund(_ context.Context, r ProviderRequest) (ProviderResult, error) {
	f.creates++
	if r != f.execution.Request {
		return ProviderResult{}, ErrExecutionConflict
	}
	return f.result, f.createError
}
func (f *executionFixture) QueryPaymentByOutTradeNo(context.Context, payment.ProviderPaymentQueryRequest) (payment.ProviderPaymentQueryResult, error) {
	f.payments++
	return f.paid, nil
}
func (f *executionFixture) CheckRefundFunding(context.Context, Execution) (FundingEvidence, error) {
	f.funding++
	return f.funds, f.fundsError
}

func runExecution(t *testing.T, f *executionFixture, now time.Time) error {
	t.Helper()
	service, err := NewExecutionService(f, f, f, f)
	if err != nil {
		t.Fatal(err)
	}
	service.now = func() time.Time { return now }
	return service.Execute(context.Background(), f.execution.TenantID, f.execution.CaseID)
}

func TestExecutionRecoversLostSubmissionWithoutAnotherRefund(t *testing.T) {
	now := time.Now().UTC()
	f := newExecutionFixture(now)
	f.execution.AttemptCount = 2
	if err := runExecution(t, f, now); err != nil {
		t.Fatal(err)
	}
	if f.queries != 1 || f.creates != 0 || f.payments != 0 || f.funding != 0 || f.recorded != 1 {
		t.Fatalf("unexpected recovery: %+v", f)
	}
}

func TestExecutionOnlyResubmitsSameRefundAfterAuthoritativeNotFound(t *testing.T) {
	now := time.Now().UTC()
	f := newExecutionFixture(now)
	f.execution.AttemptCount = 2
	f.queryError = ErrProviderRefundNotFound
	if err := runExecution(t, f, now); err != nil {
		t.Fatal(err)
	}
	if f.queries != 1 || f.creates != 1 || f.payments != 1 || f.funding != 1 || f.recorded != 1 || f.journaled != 1 {
		t.Fatalf("unexpected retry: %+v", f)
	}
}

func TestExecutionDoesNotSubmitWhenFactsAreUnknownOrFundsInsufficient(t *testing.T) {
	now := time.Now().UTC()
	for _, test := range []struct {
		name   string
		mutate func(*executionFixture)
		reason string
	}{
		{"query timeout", func(f *executionFixture) { f.execution.AttemptCount = 2; f.queryError = context.DeadlineExceeded }, "query_unavailable"},
		{"unsigned not found", func(f *executionFixture) {
			f.execution.AttemptCount = 2
			f.queryError = errors.New("RESOURCE_NOT_EXISTS")
		}, "query_unavailable"},
		{"insufficient", func(f *executionFixture) { f.funds.AvailableCents-- }, "insufficient_funds"},
		{"unknown settlement", func(f *executionFixture) { f.funds.Settlement = "unknown" }, "funding_unavailable"},
		{"funding transport failure", func(f *executionFixture) { f.fundsError = context.DeadlineExceeded }, "funding_unavailable"},
		{"wrong transaction", func(f *executionFixture) { f.paid.TransactionID = "4200000099" }, "payment_not_eligible"},
		{"past refund window", func(f *executionFixture) { at := now.Add(-366 * 24 * time.Hour); f.paid.SuccessAt = &at }, "payment_not_eligible"},
		{"provider payment in refund", func(f *executionFixture) { f.paid.TradeState = payment.ProviderTradeStateRefund }, "payment_not_eligible"},
		{"lease expiring", func(f *executionFixture) { f.execution.LeaseExpiresAt = now.Add(9 * time.Second) }, "lease_expiring"},
	} {
		t.Run(test.name, func(t *testing.T) {
			f := newExecutionFixture(now)
			test.mutate(f)
			if err := runExecution(t, f, now); err != nil {
				t.Fatal(err)
			}
			if f.creates != 0 || f.recorded != 0 || f.deferred != test.reason {
				t.Fatalf("unsafe execution: %+v", f)
			}
		})
	}
}

func TestExecutionPreservesUncertainAndAbnormalResults(t *testing.T) {
	now := time.Now().UTC()
	for _, status := range []ProviderStatus{ProviderProcessing, ProviderAbnormal, ProviderClosed, ProviderSuccess} {
		t.Run(string(status), func(t *testing.T) {
			f := newExecutionFixture(now)
			f.execution.AttemptCount = 2
			f.result.Status = status
			if status == ProviderSuccess {
				at := now.Add(-time.Second)
				f.result.SuccessAt = &at
			}
			if err := runExecution(t, f, now); err != nil {
				t.Fatal(err)
			}
			if f.recorded != 1 || f.creates != 0 {
				t.Fatalf("status handling: %+v", f)
			}
		})
	}
	f := newExecutionFixture(now)
	f.createError = context.DeadlineExceeded
	if err := runExecution(t, f, now); err != nil {
		t.Fatal(err)
	}
	if f.recorded != 0 || f.deferred != "submission_unconfirmed" {
		t.Fatal("timeout marked as complete")
	}
	f = newExecutionFixture(now)
	f.result.RefundCents++
	if err := runExecution(t, f, now); err != nil {
		t.Fatal(err)
	}
	if f.recorded != 0 || f.deferred != "invalid_provider_result" {
		t.Fatal("conflicting provider result accepted")
	}
}

func TestExecutionPropagatesPersistenceAndLeaseFailures(t *testing.T) {
	now := time.Now().UTC()
	f := newExecutionFixture(now)
	f.acquireError = ErrExecutionNotDue
	if err := runExecution(t, f, now); !errors.Is(err, ErrExecutionNotDue) {
		t.Fatal(err)
	}
	if f.creates != 0 || f.queries != 0 {
		t.Fatal("network called without lease")
	}
	f = newExecutionFixture(now)
	f.journalError = ErrExecutionConflict
	if err := runExecution(t, f, now); !errors.Is(err, ErrExecutionConflict) || f.creates != 0 {
		t.Fatal("refund was sent without durable submission ownership")
	}
	f = newExecutionFixture(now)
	f.finishError = ErrExecutionConflict
	if err := runExecution(t, f, now); !errors.Is(err, ErrExecutionConflict) {
		t.Fatal("lost persistence error")
	}
}

func TestExecutionUsesProviderDefaultFundsAndRetainsInsufficientFunds(t *testing.T) {
	now := time.Now().UTC()
	for _, insufficient := range []bool{false, true} {
		f := newExecutionFixture(now)
		f.funds = FundingEvidence{Source: FundingSourceWeChatDefault, MerchantID: f.execution.Request.MerchantID,
			OutTradeNo: f.execution.Request.OutTradeNo, ObservedAt: now, EvidenceReference: "wechat-default-account"}
		if insufficient {
			f.createError = payment.NewProviderFailure(payment.ProviderFailureRejected, "NOT_ENOUGH", nil)
		}
		if err := runExecution(t, f, now); err != nil {
			t.Fatal(err)
		}
		if f.creates != 1 || f.journaled != 1 || f.execution.Request.FundsAccount != "" {
			t.Fatalf("unexpected default funding submission: %+v", f)
		}
		if insufficient && (f.deferred != "insufficient_funds" || f.recorded != 0) {
			t.Fatal("balance rejection was reported as success")
		}
		if !insufficient && f.recorded != 1 {
			t.Fatal("matched provider result was not recorded")
		}
	}
}
