package refund

import (
	"context"
	"errors"
	"net/url"
	"regexp"
	"strings"
	"time"
)

const Currency = "CNY"

const FundingSourceWeChatDefault = "wechat_default"

type ProviderStatus string

const (
	ProviderProcessing ProviderStatus = "PROCESSING"
	ProviderSuccess    ProviderStatus = "SUCCESS"
	ProviderClosed     ProviderStatus = "CLOSED"
	ProviderAbnormal   ProviderStatus = "ABNORMAL"
)

var (
	ErrInvalidProviderRefund = errors.New("invalid xiangwan provider refund")
	// Only a cryptographically verified provider not-found response may
	// authorize resubmission of the SAME merchant refund number.
	ErrProviderRefundNotFound = errors.New("verified xiangwan provider refund not found")
	ErrFundingUnavailable     = errors.New("xiangwan refund funding evidence unavailable")
	ErrInsufficientFunds      = errors.New("xiangwan refund available balance insufficient")
	providerNumberPattern     = regexp.MustCompile(`^[0-9A-Za-z_\-|*@]{1,64}$`)
	merchantPattern           = regexp.MustCompile(`^[0-9]{6,32}$`)
	providerDigestPattern     = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

// ProviderRequest is frozen by the approval transaction from the paid Order.
// FundsAccount may be AVAILABLE only for a verified old-flow merchant. Empty
// means the provider's configured default; UNSETTLED is never sent for JSAPI.
type ProviderRequest struct {
	MerchantID    string
	OutTradeNo    string
	TransactionID string
	OutRefundNo   string
	TotalCents    int64
	RefundCents   int64
	NotifyURL     string
	Reason        string
	FundsAccount  string
}

type ProviderResult struct {
	MerchantID        string
	OutTradeNo        string
	TransactionID     string
	OutRefundNo       string
	RefundID          string
	TotalCents        int64
	RefundCents       int64
	Currency          string
	Status            ProviderStatus
	SuccessAt         *time.Time
	ProviderRequestID string
}

type ProviderPort interface {
	CreateRefund(context.Context, ProviderRequest) (ProviderResult, error)
	QueryRefund(context.Context, ProviderRequest) (ProviderResult, error)
}

type VerifiedNotification struct {
	NotificationID string
	CreatedAt      time.Time
	EventType      string
	PayloadDigest  string
	Refund         ProviderResult
}

func ValidateProviderRequest(request ProviderRequest) error {
	callback, err := url.Parse(request.NotifyURL)
	if !merchantPattern.MatchString(request.MerchantID) ||
		!providerNumberPattern.MatchString(request.OutTradeNo) ||
		!providerNumberPattern.MatchString(request.TransactionID) ||
		!providerNumberPattern.MatchString(request.OutRefundNo) ||
		request.TotalCents <= 0 || request.RefundCents <= 0 ||
		request.RefundCents > request.TotalCents ||
		request.Reason != strings.TrimSpace(request.Reason) || len([]byte(request.Reason)) > 80 ||
		strings.ContainsAny(request.Reason, "\r\n\x00") ||
		(request.FundsAccount != "" && request.FundsAccount != "AVAILABLE") ||
		err != nil || callback.Scheme != "https" || callback.Hostname() == "" ||
		callback.User != nil || callback.RawQuery != "" || callback.ForceQuery || callback.Fragment != "" ||
		request.NotifyURL != strings.TrimSpace(request.NotifyURL) {
		return ErrInvalidProviderRefund
	}
	return nil
}

func ValidateProviderResult(result ProviderResult, request ProviderRequest) error {
	if ValidateProviderRequest(request) != nil ||
		result.MerchantID != request.MerchantID || result.OutTradeNo != request.OutTradeNo ||
		result.TransactionID != request.TransactionID || result.OutRefundNo != request.OutRefundNo ||
		!providerNumberPattern.MatchString(result.RefundID) ||
		result.TotalCents != request.TotalCents || result.RefundCents != request.RefundCents ||
		result.Currency != Currency ||
		len([]rune(result.ProviderRequestID)) > 128 ||
		strings.ContainsAny(result.ProviderRequestID, "\r\n\x00") {
		return ErrInvalidProviderRefund
	}
	switch result.Status {
	case ProviderSuccess:
		if result.SuccessAt == nil || result.SuccessAt.IsZero() {
			return ErrInvalidProviderRefund
		}
	case ProviderProcessing, ProviderClosed, ProviderAbnormal:
		if result.SuccessAt != nil {
			return ErrInvalidProviderRefund
		}
	default:
		return ErrInvalidProviderRefund
	}
	return nil
}

func ValidateVerifiedNotification(notification VerifiedNotification) error {
	result := notification.Refund
	// A callback does not contain a callback URL or a funding selection. These
	// placeholders validate its shape only; the application MUST match it again
	// against the immutable approved request before changing any financial fact.
	request := ProviderRequest{
		MerchantID: result.MerchantID, OutTradeNo: result.OutTradeNo,
		TransactionID: result.TransactionID, OutRefundNo: result.OutRefundNo,
		TotalCents: result.TotalCents, RefundCents: result.RefundCents,
		NotifyURL: "https://callback.invalid/refund",
	}
	if !providerNumberPattern.MatchString(notification.NotificationID) ||
		notification.CreatedAt.IsZero() || !providerDigestPattern.MatchString(notification.PayloadDigest) ||
		notification.EventType != "REFUND."+string(result.Status) ||
		result.Status == ProviderProcessing || result.ProviderRequestID != "" ||
		ValidateProviderResult(result, request) != nil ||
		(result.SuccessAt != nil && result.SuccessAt.After(notification.CreatedAt)) {
		return ErrInvalidProviderRefund
	}
	return nil
}

type SettlementStatus string

const (
	SettlementUnsettled SettlementStatus = "unsettled"
	SettlementSettled   SettlementStatus = "settled"
)

// FundingEvidence must come from a trusted merchant integration, never an
// administrator form or an elapsed-day inference. Evidence is bound to this
// order, merchant and merchant credential generation by the application.
type FundingEvidence struct {
	Source            string
	FundsFlow         string
	MerchantID        string
	OutTradeNo        string
	Settlement        SettlementStatus
	AvailableCents    int64
	ObservedAt        time.Time
	EvidenceReference string
}

func CheckFunding(evidence FundingEvidence, request ProviderRequest, now time.Time) error {
	if ValidateProviderRequest(request) != nil || now.IsZero() ||
		evidence.MerchantID != request.MerchantID || evidence.OutTradeNo != request.OutTradeNo ||
		evidence.ObservedAt.IsZero() || evidence.ObservedAt.After(now) ||
		now.Sub(evidence.ObservedAt) > time.Minute || evidence.AvailableCents < 0 ||
		(evidence.Source != FundingSourceWeChatDefault && evidence.FundsFlow != "old" && evidence.FundsFlow != "new") ||
		(request.FundsAccount == "AVAILABLE" && evidence.FundsFlow != "old") ||
		strings.TrimSpace(evidence.EvidenceReference) == "" || len([]rune(evidence.EvidenceReference)) > 500 {
		return ErrFundingUnavailable
	}
	// With the provider-default account, WeChat authoritatively accepts or
	// rejects funding in the refund call. No local balance or settlement is inferred.
	if evidence.Source == FundingSourceWeChatDefault {
		if request.FundsAccount != "" || evidence.FundsFlow != "" || evidence.Settlement != "" || evidence.AvailableCents != 0 {
			return ErrFundingUnavailable
		}
		return nil
	}
	if evidence.Source != "" {
		return ErrFundingUnavailable
	}
	switch evidence.Settlement {
	case SettlementUnsettled:
		if (request.FundsAccount == "AVAILABLE" || evidence.FundsFlow == "new") && evidence.AvailableCents < request.RefundCents {
			return ErrInsufficientFunds
		}
		return nil
	case SettlementSettled:
		if evidence.AvailableCents < request.RefundCents {
			return ErrInsufficientFunds
		}
		return nil
	default:
		return ErrFundingUnavailable
	}
}
