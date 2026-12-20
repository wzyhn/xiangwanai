package wechatpay

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"time"

	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/refund"
)

// RefundNotificationDecoder authenticates the original bytes with the same
// public-key configuration as payment callbacks. Refund resources use
// refund_status (not the query API's status) and carry a merchant identity.
type RefundNotificationDecoder struct{ payment *NotificationDecoder }

func NewRefundNotificationDecoder(config NotificationConfig) (*RefundNotificationDecoder, error) {
	decoder, err := NewNotificationDecoder(config)
	if err != nil {
		return nil, err
	}
	return &RefundNotificationDecoder{payment: decoder}, nil
}

func (decoder *RefundNotificationDecoder) Decode(ctx context.Context, request *http.Request) (refund.VerifiedNotification, error) {
	if decoder == nil || decoder.payment == nil || decoder.payment.handler == nil ||
		ctx == nil || request == nil || request.Body == nil {
		return refund.VerifiedNotification{}, ErrInvalidNotification
	}
	raw, err := io.ReadAll(io.LimitReader(request.Body, maxNotificationBodyBytes+1))
	if err != nil || len(raw) == 0 || len(raw) > maxNotificationBodyBytes {
		return refund.VerifiedNotification{}, ErrInvalidNotification
	}
	_ = request.Body.Close()
	request.Body = io.NopCloser(bytes.NewReader(raw))
	var shape struct {
		Resource *json.RawMessage `json:"resource"`
	}
	if json.Unmarshal(raw, &shape) != nil || shape.Resource == nil || bytes.Equal(*shape.Resource, []byte("null")) {
		return refund.VerifiedNotification{}, ErrInvalidNotification
	}
	var resource struct {
		MerchantID    string                `json:"mchid"`
		OutTradeNo    string                `json:"out_trade_no"`
		TransactionID string                `json:"transaction_id"`
		OutRefundNo   string                `json:"out_refund_no"`
		RefundID      string                `json:"refund_id"`
		Status        refund.ProviderStatus `json:"refund_status"`
		SuccessAt     *time.Time            `json:"success_time"`
		Amount        struct {
			Total    int64   `json:"total"`
			Refund   int64   `json:"refund"`
			Currency *string `json:"currency"`
		} `json:"amount"`
	}
	envelope, err := decoder.payment.handler.ParseNotifyRequest(ctx, request, &resource)
	if err != nil || envelope == nil || envelope.Resource == nil || envelope.CreateTime == nil ||
		envelope.ResourceType != "encrypt-resource" || envelope.Resource.OriginalType != "refund" ||
		resource.MerchantID != decoder.payment.merchantID {
		return refund.VerifiedNotification{}, ErrInvalidNotification
	}
	digest := sha256.Sum256(raw)
	// Domestic refund callbacks omit currency in the documented resource.
	// This API supports CNY only. Reject a conflicting explicit value rather
	// than requiring a field that legitimate WeChat notifications do not send.
	currency := refund.Currency
	if resource.Amount.Currency != nil {
		currency = *resource.Amount.Currency
	}
	result := refund.VerifiedNotification{
		NotificationID: envelope.ID, CreatedAt: envelope.CreateTime.UTC(),
		EventType: envelope.EventType, PayloadDigest: hex.EncodeToString(digest[:]),
		Refund: refund.ProviderResult{
			MerchantID: resource.MerchantID, OutTradeNo: resource.OutTradeNo,
			TransactionID: resource.TransactionID, OutRefundNo: resource.OutRefundNo,
			RefundID: resource.RefundID, Status: resource.Status, SuccessAt: resource.SuccessAt,
			TotalCents: resource.Amount.Total, RefundCents: resource.Amount.Refund,
			Currency: currency,
		},
	}
	if refund.ValidateVerifiedNotification(result) != nil {
		return refund.VerifiedNotification{}, ErrInvalidNotification
	}
	return result, nil
}
