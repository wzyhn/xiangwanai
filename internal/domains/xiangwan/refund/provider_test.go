package refund

import (
	"errors"
	"testing"
	"time"
)

func providerRequestFixture() ProviderRequest {
	return ProviderRequest{MerchantID: "1900000109", OutTradeNo: "XW-ORDER-1",
		TransactionID: "4200000001", OutRefundNo: "XW-REFUND-1", TotalCents: 10000,
		RefundCents: 3000, NotifyURL: "https://xiangwan.example.com/api/v1/xiangwan/integrations/wechat-pay/refund-notifications",
		Reason: "活动取消"}
}

func providerResultFixture(request ProviderRequest) ProviderResult {
	return ProviderResult{MerchantID: request.MerchantID, OutTradeNo: request.OutTradeNo,
		TransactionID: request.TransactionID, OutRefundNo: request.OutRefundNo,
		RefundID: "5030000001", TotalCents: request.TotalCents, RefundCents: request.RefundCents,
		Currency: Currency, Status: ProviderProcessing}
}

func TestProviderRefundRejectsChangedFinancialIdentity(t *testing.T) {
	request := providerRequestFixture()
	for _, test := range []struct {
		name   string
		mutate func(*ProviderResult)
	}{
		{"merchant", func(v *ProviderResult) { v.MerchantID = "1900000110" }},
		{"order", func(v *ProviderResult) { v.OutTradeNo = "XW-ORDER-2" }},
		{"transaction", func(v *ProviderResult) { v.TransactionID = "4200000002" }},
		{"refund number", func(v *ProviderResult) { v.OutRefundNo = "XW-REFUND-2" }},
		{"refund amount", func(v *ProviderResult) { v.RefundCents++ }},
		{"order amount", func(v *ProviderResult) { v.TotalCents++ }},
		{"currency", func(v *ProviderResult) { v.Currency = "USD" }},
		{"missing refund id", func(v *ProviderResult) { v.RefundID = "" }},
		{"unknown status", func(v *ProviderResult) { v.Status = "ACCEPTED" }},
		{"success without time", func(v *ProviderResult) { v.Status = ProviderSuccess }},
		{"processing with success time", func(v *ProviderResult) { at := time.Now(); v.SuccessAt = &at }},
	} {
		t.Run(test.name, func(t *testing.T) {
			v := providerResultFixture(request)
			test.mutate(&v)
			if !errors.Is(ValidateProviderResult(v, request), ErrInvalidProviderRefund) {
				t.Fatal("accepted conflicting provider fact")
			}
		})
	}
	for _, status := range []ProviderStatus{ProviderProcessing, ProviderAbnormal, ProviderClosed, ProviderSuccess} {
		v := providerResultFixture(request)
		v.Status = status
		if status == ProviderSuccess {
			at := time.Now()
			v.SuccessAt = &at
		}
		if err := ValidateProviderResult(v, request); err != nil {
			t.Fatalf("valid %s: %v", status, err)
		}
	}
}

func TestProviderRefundRequestRejectsUnsafeAmountsAndCallbackURLs(t *testing.T) {
	for _, test := range []struct {
		name   string
		mutate func(*ProviderRequest)
	}{
		{"zero", func(v *ProviderRequest) { v.RefundCents = 0 }},
		{"exceeds paid", func(v *ProviderRequest) { v.RefundCents = v.TotalCents + 1 }},
		{"negative", func(v *ProviderRequest) { v.RefundCents = -1 }},
		{"special deposit account", func(v *ProviderRequest) { v.FundsAccount = "UNSETTLED" }},
		{"reason bytes", func(v *ProviderRequest) {
			v.Reason = "活动取消活动取消活动取消活动取消活动取消活动取消活动取消"
		}},
		{"query", func(v *ProviderRequest) { v.NotifyURL += "?token=secret" }},
		{"empty query", func(v *ProviderRequest) { v.NotifyURL += "?" }},
		{"fragment", func(v *ProviderRequest) { v.NotifyURL += "#fragment" }},
		{"http", func(v *ProviderRequest) { v.NotifyURL = "http://example.com/refund" }},
		{"userinfo", func(v *ProviderRequest) { v.NotifyURL = "https://user:pass@example.com/refund" }},
	} {
		t.Run(test.name, func(t *testing.T) {
			v := providerRequestFixture()
			test.mutate(&v)
			if !errors.Is(ValidateProviderRequest(v), ErrInvalidProviderRefund) {
				t.Fatal("accepted invalid request")
			}
		})
	}
}

func TestFundingRequiresFreshBoundEvidenceAndVerifiedFundsFlow(t *testing.T) {
	now := time.Now().UTC()
	request := providerRequestFixture()
	base := FundingEvidence{MerchantID: request.MerchantID, OutTradeNo: request.OutTradeNo,
		FundsFlow: "old", Settlement: SettlementUnsettled, ObservedAt: now, EvidenceReference: "merchant-integration-evidence-1"}
	for _, test := range []struct {
		name   string
		mutate func(*FundingEvidence)
		want   error
	}{
		{"unsettled zero balance", func(v *FundingEvidence) {}, nil},
		{"new flow unsettled zero", func(v *FundingEvidence) { v.FundsFlow = "new" }, ErrInsufficientFunds},
		{"new flow unsettled funded", func(v *FundingEvidence) { v.FundsFlow = "new"; v.AvailableCents = 3000 }, nil},
		{"unknown flow", func(v *FundingEvidence) { v.FundsFlow = "" }, ErrFundingUnavailable},
		{"settled enough", func(v *FundingEvidence) { v.Settlement = SettlementSettled; v.AvailableCents = 3000 }, nil},
		{"settled insufficient", func(v *FundingEvidence) { v.Settlement = SettlementSettled; v.AvailableCents = 2999 }, ErrInsufficientFunds},
		{"unknown settlement", func(v *FundingEvidence) { v.Settlement = "unknown" }, ErrFundingUnavailable},
		{"stale", func(v *FundingEvidence) { v.ObservedAt = now.Add(-time.Minute - time.Nanosecond) }, ErrFundingUnavailable},
		{"future", func(v *FundingEvidence) { v.ObservedAt = now.Add(time.Second) }, ErrFundingUnavailable},
		{"wrong merchant", func(v *FundingEvidence) { v.MerchantID = "1900000110" }, ErrFundingUnavailable},
		{"wrong order", func(v *FundingEvidence) { v.OutTradeNo = "XW-ORDER-2" }, ErrFundingUnavailable},
		{"missing evidence", func(v *FundingEvidence) { v.EvidenceReference = "" }, ErrFundingUnavailable},
	} {
		t.Run(test.name, func(t *testing.T) {
			v := base
			test.mutate(&v)
			if err := CheckFunding(v, request, now); !errors.Is(err, test.want) {
				t.Fatalf("got %v want %v", err, test.want)
			}
		})
	}
	request.FundsAccount = "AVAILABLE"
	if err := CheckFunding(base, request, now); !errors.Is(err, ErrInsufficientFunds) {
		t.Fatal("explicit balance funding bypassed balance check")
	}
}

func TestApprovedPartialPreservesRequestAndCannotBecomeManualFullRefund(t *testing.T) {
	now := time.Now().UTC()
	current, err := NewCase(validNewCaseCommand(now))
	if err != nil {
		t.Fatal(err)
	}
	pending := current
	current, _, err = StartProcessing(current, StartProcessingCommand{HandledBy: current.PrincipalID, At: now.Add(time.Second)})
	if err != nil {
		t.Fatal(err)
	}
	command := CompleteCommand{HandledBy: current.PrincipalID, ExternalRefundID: "5030000001", EvidenceReference: "wechat-refund:XW-REFUND-1", At: now.Add(2 * time.Second)}
	for _, amount := range []int64{-1, 0, current.RequestedRefundCents + 1} {
		if _, _, err = CompleteApproved(current, command, amount); !errors.Is(err, ErrInvalidRefund) {
			t.Fatalf("invalid approved amount %d: %v", amount, err)
		}
	}
	completed, changed, err := CompleteApproved(current, command, 3000)
	if err != nil || !changed || completed.RequestedRefundCents != current.RequestedRefundCents || completed.SuccessfulRefundCents != 3000 {
		t.Fatalf("partial completion %+v %v", completed, err)
	}
	if _, changed, err = CompleteApproved(completed, command, 3000); err != nil || changed {
		t.Fatalf("partial replay %v", err)
	}
	if _, _, err = Complete(completed, command); !errors.Is(err, ErrRefundReplayConflict) {
		t.Fatal("manual full completion rewrote terminal partial amount")
	}
	if _, _, err = CompleteApproved(completed, command, 6000); !errors.Is(err, ErrRefundReplayConflict) {
		t.Fatal("second approval rewrote terminal partial amount")
	}
	if _, _, err = CompleteApproved(pending, command, 3000); !errors.Is(err, ErrRefundReplayConflict) {
		t.Fatal("completed without processing approval")
	}
}
