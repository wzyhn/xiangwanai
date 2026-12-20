package wechatpay

import (
	"context"
	"errors"
	"net/http"

	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/payment"
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/refund"
	wechatpaycore "github.com/wechatpay-apiv3/wechatpay-go/core"
	"github.com/wechatpay-apiv3/wechatpay-go/services/refunddomestic"
)

type refundClient interface {
	Create(context.Context, refunddomestic.CreateRequest) (*refunddomestic.Refund, *wechatpaycore.APIResult, error)
	QueryByOutRefundNo(context.Context, refunddomestic.QueryByOutRefundNoRequest) (*refunddomestic.Refund, *wechatpaycore.APIResult, error)
}

var _ refund.ProviderPort = (*Provider)(nil)

func (provider *Provider) CreateRefund(ctx context.Context, request refund.ProviderRequest) (refund.ProviderResult, error) {
	if provider == nil || provider.refunds == nil || ctx == nil ||
		request.MerchantID != provider.merchantID || refund.ValidateProviderRequest(request) != nil {
		return refund.ProviderResult{}, refund.ErrInvalidProviderRefund
	}
	payload := refunddomestic.CreateRequest{
		// Exactly one payment identifier is sent. The verified response must
		// still match BOTH immutable identifiers from the paid Order.
		TransactionId: wechatpaycore.String(request.TransactionID),
		OutRefundNo:   wechatpaycore.String(request.OutRefundNo),
		NotifyUrl:     wechatpaycore.String(request.NotifyURL),
		Amount: &refunddomestic.AmountReq{
			Refund: wechatpaycore.Int64(request.RefundCents),
			Total:  wechatpaycore.Int64(request.TotalCents), Currency: wechatpaycore.String(refund.Currency),
		},
	}
	if request.Reason != "" {
		payload.Reason = wechatpaycore.String(request.Reason)
	}
	if request.FundsAccount == "AVAILABLE" {
		account := refunddomestic.ReqFundsAccount("AVAILABLE")
		payload.FundsAccount = &account
	}
	response, apiResult, err := provider.refunds.Create(ctx, payload)
	return provider.refundResult(response, apiResult, err, request)
}

func (provider *Provider) QueryRefund(ctx context.Context, request refund.ProviderRequest) (refund.ProviderResult, error) {
	if provider == nil || provider.refunds == nil || ctx == nil ||
		request.MerchantID != provider.merchantID || refund.ValidateProviderRequest(request) != nil {
		return refund.ProviderResult{}, refund.ErrInvalidProviderRefund
	}
	response, apiResult, err := provider.refunds.QueryByOutRefundNo(ctx,
		refunddomestic.QueryByOutRefundNoRequest{OutRefundNo: wechatpaycore.String(request.OutRefundNo)})
	var apiError *wechatpaycore.APIError
	if errors.As(err, &apiError) && apiError.Code == "RESOURCE_NOT_EXISTS" {
		// SDK v0.2.21 checks non-2xx errors before signature verification.
		// Explicitly verify the error body before using absence as retry evidence.
		if apiError.StatusCode == http.StatusNotFound && provider.refundErrorValidator != nil &&
			apiResult != nil && apiResult.Response != nil && apiResult.Response.Body != nil &&
			provider.refundErrorValidator.Validate(ctx, apiResult.Response) == nil {
			return refund.ProviderResult{}, refund.ErrProviderRefundNotFound
		}
		return refund.ProviderResult{}, payment.NewProviderFailure(payment.ProviderFailureInvalidResponse, "", refund.ErrInvalidProviderRefund)
	}
	return provider.refundResult(response, apiResult, err, request)
}

func (provider *Provider) refundResult(response *refunddomestic.Refund, apiResult *wechatpaycore.APIResult,
	err error, request refund.ProviderRequest) (refund.ProviderResult, error) {
	if err != nil {
		class, code := classifyProviderError(err)
		return refund.ProviderResult{}, payment.NewProviderFailure(class, code, err)
	}
	result, err := projectRefundResult(response, provider.merchantID)
	if err == nil {
		result.ProviderRequestID = providerRequestID(apiResult)
		err = refund.ValidateProviderResult(result, request)
	}
	if err != nil {
		return refund.ProviderResult{}, payment.NewProviderFailure(payment.ProviderFailureInvalidResponse, "", err)
	}
	return result, nil
}

func projectRefundResult(response *refunddomestic.Refund, merchantID string) (refund.ProviderResult, error) {
	if response == nil || response.RefundId == nil || response.OutRefundNo == nil ||
		response.OutTradeNo == nil || response.TransactionId == nil || response.Status == nil ||
		response.Amount == nil || response.Amount.Total == nil || response.Amount.Refund == nil ||
		response.Amount.Currency == nil {
		return refund.ProviderResult{}, refund.ErrInvalidProviderRefund
	}
	result := refund.ProviderResult{
		MerchantID: merchantID, OutTradeNo: *response.OutTradeNo, TransactionID: *response.TransactionId,
		OutRefundNo: *response.OutRefundNo, RefundID: *response.RefundId,
		TotalCents: *response.Amount.Total, RefundCents: *response.Amount.Refund,
		Currency: *response.Amount.Currency, Status: refund.ProviderStatus(*response.Status),
	}
	if response.SuccessTime != nil {
		at := response.SuccessTime.UTC()
		result.SuccessAt = &at
	}
	return result, nil
}
