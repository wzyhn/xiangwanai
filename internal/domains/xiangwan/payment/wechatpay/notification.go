package wechatpay

import (
	"bytes"
	"context"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/payment"
	"github.com/wzyhn/xiangwanai/internal/pkg/logx"
	"github.com/wechatpay-apiv3/wechatpay-go/core/auth/verifiers"
	wechatpaynotify "github.com/wechatpay-apiv3/wechatpay-go/core/notify"
	wechatpayments "github.com/wechatpay-apiv3/wechatpay-go/services/payments"
	"go.uber.org/zap"
)

var (
	ErrInvalidNotificationConfig = errors.New("invalid xiangwan WeChat Pay notification config")
	ErrInvalidNotification       = errors.New("invalid xiangwan WeChat Pay notification")
)

const maxNotificationBodyBytes = 64 * 1024

type NotificationConfig struct {
	AppID                string
	MerchantID           string
	APIv3Key             string
	WeChatPayPublicKeyID string
	WeChatPayPublicKey   *rsa.PublicKey
}

// NotificationDecoder verifies the raw request signature before the official
// SDK decrypts its AES-256-GCM resource. It returns only a normalized payment
// fact and a digest; raw provider payloads never cross this boundary.
type NotificationDecoder struct {
	appID       string
	merchantID  string
	publicKeyID string
	handler     *wechatpaynotify.Handler
}

func NewNotificationDecoder(
	config NotificationConfig,
) (*NotificationDecoder, error) {
	if !validNotificationConfig(config) {
		return nil, ErrInvalidNotificationConfig
	}
	verifier := verifiers.NewSHA256WithRSAPubkeyVerifier(
		config.WeChatPayPublicKeyID,
		*config.WeChatPayPublicKey,
	)
	handler, err := wechatpaynotify.NewRSANotifyHandler(config.APIv3Key, verifier)
	if err != nil {
		return nil, ErrInvalidNotificationConfig
	}
	return &NotificationDecoder{
		appID:       config.AppID,
		merchantID:  config.MerchantID,
		publicKeyID: config.WeChatPayPublicKeyID,
		handler:     handler,
	}, nil
}

func (decoder *NotificationDecoder) Decode(
	ctx context.Context,
	request *http.Request,
) (payment.VerifiedPaymentNotification, error) {
	if decoder == nil || decoder.handler == nil || ctx == nil ||
		request == nil || request.Body == nil {
		return payment.VerifiedPaymentNotification{}, ErrInvalidNotification
	}
	rawBody, err := io.ReadAll(io.LimitReader(request.Body, maxNotificationBodyBytes+1))
	if err != nil || len(rawBody) == 0 || len(rawBody) > maxNotificationBodyBytes {
		return payment.VerifiedPaymentNotification{}, ErrInvalidNotification
	}
	_ = request.Body.Close()
	request.Body = io.NopCloser(bytes.NewReader(rawBody))

	// The upstream SDK dereferences resource while parsing. Check only the
	// structural prerequisite here; authenticity is established immediately
	// afterwards over the untouched raw bytes.
	var shape struct {
		Resource *json.RawMessage `json:"resource"`
	}
	if json.Unmarshal(rawBody, &shape) != nil || shape.Resource == nil ||
		len(*shape.Resource) == 0 || bytes.Equal(*shape.Resource, []byte("null")) {
		return rejectPaymentNotification(ctx, "envelope_shape")
	}
	if serial := request.Header.Get("Wechatpay-Serial"); serial != decoder.publicKeyID {
		return rejectPaymentNotification(ctx, "signing_key_mismatch")
	}

	var transaction wechatpayments.Transaction
	envelope, err := decoder.handler.ParseNotifyRequest(ctx, request, &transaction)
	if err != nil {
		// The pinned SDK returns an envelope only after signature verification.
		// Classify its error locally and keep the original message out of logs.
		message := err.Error()
		switch {
		case strings.HasPrefix(message, "unmarshal plaintext to content failed:"):
			return rejectPaymentNotification(ctx, "transaction_json")
		case envelope != nil && envelope.Resource != nil:
			if _, err := base64.StdEncoding.DecodeString(envelope.Resource.Ciphertext); err != nil {
				return rejectPaymentNotification(ctx, "resource_ciphertext_encoding")
			}
			return rejectPaymentNotification(ctx, "resource_authentication")
		case strings.HasPrefix(message, "invalid notification,"):
			return rejectPaymentNotification(ctx, "signature_verification")
		default:
			return rejectPaymentNotification(ctx, "sdk_envelope")
		}
	}
	if envelope == nil || envelope.Resource == nil || envelope.CreateTime == nil {
		return rejectPaymentNotification(ctx, "envelope_fields")
	}
	result, err := projectPaymentQueryResult(&transaction, nil)
	if err != nil {
		return rejectPaymentNotification(ctx, "transaction_fields")
	}
	if result.AppID != decoder.appID || result.MerchantID != decoder.merchantID {
		return rejectPaymentNotification(ctx, "merchant_or_app")
	}
	digest := sha256.Sum256(rawBody)
	notification := payment.VerifiedPaymentNotification{
		NotificationID: envelope.ID,
		CreatedAt:      envelope.CreateTime.UTC(),
		EventType:      envelope.EventType,
		ResourceType:   envelope.ResourceType,
		OriginalType:   envelope.Resource.OriginalType,
		PayloadDigest:  hex.EncodeToString(digest[:]),
		Transaction:    result,
	}
	if payment.ValidateVerifiedPaymentNotification(notification) != nil {
		return rejectPaymentNotification(ctx, "notification_fields")
	}
	return notification, nil
}

func rejectPaymentNotification(ctx context.Context, stage string) (payment.VerifiedPaymentNotification, error) {
	// The SDK error can contain the request and signature headers. Log only a
	// fixed stage so operators can correlate the rejection with the request ID.
	logx.FromContext(ctx).Warn("xiangwan payment notification rejected", zap.String("stage", stage))
	return payment.VerifiedPaymentNotification{}, ErrInvalidNotification
}

func validNotificationConfig(config NotificationConfig) bool {
	return config.AppID != "" && config.AppID == strings.TrimSpace(config.AppID) &&
		len([]rune(config.AppID)) <= 64 &&
		merchantIDPattern.MatchString(config.MerchantID) &&
		len([]byte(config.APIv3Key)) == 32 &&
		config.APIv3Key == strings.TrimSpace(config.APIv3Key) &&
		!strings.ContainsAny(config.APIv3Key, "\r\n\x00") &&
		publicKeyIDPattern.MatchString(config.WeChatPayPublicKeyID) &&
		config.WeChatPayPublicKey != nil && config.WeChatPayPublicKey.N != nil &&
		config.WeChatPayPublicKey.N.Sign() > 0 && config.WeChatPayPublicKey.E > 0
}
