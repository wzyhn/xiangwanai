package wechatpay

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/payment"
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/refund"
)

type refundTransport func(*http.Request) (*http.Response, error)

func (transport refundTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	return transport(request)
}

func refundRequestFixture() refund.ProviderRequest {
	return refund.ProviderRequest{MerchantID: testNotificationMerchant, OutTradeNo: testNotificationOutTrade,
		TransactionID: testNotificationProviderID, OutRefundNo: "XW-REFUND-01", TotalCents: 9900, RefundCents: 3000,
		NotifyURL: "https://xiangwan.example.com/api/v1/xiangwan/integrations/wechat-pay/refund-notifications", Reason: "活动取消"}
}

func refundResponseFixture(request refund.ProviderRequest) map[string]any {
	return map[string]any{"refund_id": "50300000001", "out_refund_no": request.OutRefundNo,
		"out_trade_no": request.OutTradeNo, "transaction_id": request.TransactionID, "status": "PROCESSING",
		"amount": map[string]any{"refund": request.RefundCents, "total": request.TotalCents, "currency": "CNY"}}
}

func signedRefundResponse(t *testing.T, key *rsa.PrivateKey, status int, body []byte) *http.Response {
	t.Helper()
	now := time.Now().Unix()
	nonce := "refund-response-nonce"
	hash := sha256.Sum256([]byte(fmt.Sprintf("%d\n%s\n%s\n", now, nonce, body)))
	signature, err := rsa.SignPKCS1v15(rand.Reader, key, crypto.SHA256, hash[:])
	if err != nil {
		t.Fatal(err)
	}
	recorder := httptest.NewRecorder()
	recorder.Header().Set("Wechatpay-Serial", testNotificationPublicID)
	recorder.Header().Set("Wechatpay-Timestamp", strconv.FormatInt(now, 10))
	recorder.Header().Set("Wechatpay-Nonce", nonce)
	recorder.Header().Set("Wechatpay-Signature", base64.StdEncoding.EncodeToString(signature))
	recorder.Header().Set("Request-ID", "refund-request-01")
	recorder.Header().Set("Content-Type", "application/json")
	recorder.WriteHeader(status)
	if _, err := recorder.Write(body); err != nil {
		t.Fatal(err)
	}
	return recorder.Result()
}

func newRefundTestProvider(t *testing.T, key *rsa.PrivateKey, transport refundTransport) *Provider {
	t.Helper()
	provider, err := NewProvider(context.Background(), Config{MerchantID: testNotificationMerchant,
		MerchantCertificateSerial: "ABCDEF0123456789", MerchantPrivateKey: key,
		WeChatPayPublicKeyID: testNotificationPublicID, WeChatPayPublicKey: &key.PublicKey,
		HTTPClient: &http.Client{Timeout: DefaultHTTPTimeout, Transport: transport}})
	if err != nil {
		t.Fatal(err)
	}
	return provider
}

func TestRefundProviderUsesRealSDKWithSignedFullAndPartialResponses(t *testing.T) {
	key := mustNotificationRSAKey(t)
	for _, amount := range []int64{3000, 9900} {
		t.Run(strconv.FormatInt(amount, 10), func(t *testing.T) {
			request := refundRequestFixture()
			request.RefundCents = amount
			calls := 0
			provider := newRefundTestProvider(t, key, func(httpRequest *http.Request) (*http.Response, error) {
				calls++
				if httpRequest.URL.Host != "api.mch.weixin.qq.com" || !strings.Contains(httpRequest.Header.Get("Authorization"), `mchid="`+request.MerchantID+`"`) {
					t.Fatal("missing merchant authentication")
				}
				if calls == 1 {
					if httpRequest.Method != http.MethodPost || httpRequest.URL.Path != "/v3/refund/domestic/refunds" {
						t.Fatal("incorrect create endpoint")
					}
					var payload map[string]any
					if err := json.NewDecoder(httpRequest.Body).Decode(&payload); err != nil {
						t.Fatal(err)
					}
					if payload["transaction_id"] != request.TransactionID || payload["out_refund_no"] != request.OutRefundNo ||
						payload["notify_url"] != request.NotifyURL || payload["reason"] != request.Reason || payload["out_trade_no"] != nil || payload["funds_account"] != nil || payload["sub_mchid"] != nil {
						t.Fatalf("unsafe payload: %+v", payload)
					}
					value := payload["amount"].(map[string]any)
					if value["total"] != float64(request.TotalCents) || value["refund"] != float64(amount) || value["currency"] != "CNY" {
						t.Fatalf("wrong amount %+v", value)
					}
				} else if httpRequest.Method != http.MethodGet || httpRequest.URL.Path != "/v3/refund/domestic/refunds/"+request.OutRefundNo || httpRequest.URL.RawQuery != "" {
					t.Fatal("query changed immutable refund number")
				}
				payload := refundResponseFixture(request)
				if calls == 2 {
					payload["status"] = "SUCCESS"
					payload["success_time"] = time.Now().Add(-time.Minute).UTC().Format(time.RFC3339)
				}
				body, err := json.Marshal(payload)
				if err != nil {
					t.Fatal(err)
				}
				return signedRefundResponse(t, key, http.StatusOK, body), nil
			})
			result, err := provider.CreateRefund(context.Background(), request)
			if err != nil || result.Status != refund.ProviderProcessing || result.SuccessAt != nil || result.RefundCents != amount {
				t.Fatalf("create %+v %v", result, err)
			}
			result, err = provider.QueryRefund(context.Background(), request)
			if err != nil || result.Status != refund.ProviderSuccess || result.SuccessAt == nil || result.ProviderRequestID != "refund-request-01" {
				t.Fatalf("query %+v %v", result, err)
			}
			if calls != 2 {
				t.Fatal("unexpected provider calls")
			}
		})
	}
}

func TestRefundProviderRequiresSignedNotFoundBeforeRetry(t *testing.T) {
	key := mustNotificationRSAKey(t)
	for _, test := range []struct {
		name       string
		status     int
		signed     bool
		tamper     bool
		wantAbsent bool
	}{
		{"signed missing", 404, true, false, true},
		{"unsigned missing", 404, false, false, false},
		{"tampered error", 404, true, true, false},
		{"wrong status", 400, true, false, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			provider := newRefundTestProvider(t, key, func(*http.Request) (*http.Response, error) {
				body := []byte(`{"code":"RESOURCE_NOT_EXISTS","message":"synthetic provider detail"}`)
				response := signedRefundResponse(t, key, test.status, body)
				if !test.signed {
					response.Header.Del("Wechatpay-Signature")
				}
				if test.tamper {
					response.Body = io.NopCloser(strings.NewReader(string(body) + " "))
				}
				return response, nil
			})
			_, err := provider.QueryRefund(context.Background(), refundRequestFixture())
			if errors.Is(err, refund.ErrProviderRefundNotFound) != test.wantAbsent {
				t.Fatalf("absence classification: %v", err)
			}
			if err == nil || strings.Contains(err.Error(), "synthetic provider detail") {
				t.Fatalf("unsafe error %v", err)
			}
		})
	}
}

func TestRefundProviderRejectsUnsignedOrMismatchedSuccess(t *testing.T) {
	key := mustNotificationRSAKey(t)
	for _, test := range []struct {
		name     string
		mutate   func(map[string]any)
		unsigned bool
	}{
		{"signature", func(map[string]any) {}, true},
		{"refund number", func(p map[string]any) { p["out_refund_no"] = "OTHER" }, false},
		{"transaction", func(p map[string]any) { p["transaction_id"] = "OTHER" }, false},
		{"amount", func(p map[string]any) { p["amount"].(map[string]any)["refund"] = int64(3001) }, false},
		{"currency", func(p map[string]any) { p["amount"].(map[string]any)["currency"] = "USD" }, false},
		{"unknown status", func(p map[string]any) { p["status"] = "ACCEPTED" }, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			request := refundRequestFixture()
			provider := newRefundTestProvider(t, key, func(*http.Request) (*http.Response, error) {
				payload := refundResponseFixture(request)
				test.mutate(payload)
				body, err := json.Marshal(payload)
				if err != nil {
					t.Fatal(err)
				}
				response := signedRefundResponse(t, key, http.StatusOK, body)
				if test.unsigned {
					response.Header.Del("Wechatpay-Signature")
				}
				return response, nil
			})
			if _, err := provider.CreateRefund(context.Background(), request); err == nil {
				t.Fatal("accepted untrusted financial response")
			}
		})
	}
}

func TestRefundProviderMapsInsufficientFundsWithoutProviderPayload(t *testing.T) {
	key := mustNotificationRSAKey(t)
	provider := newRefundTestProvider(t, key, func(*http.Request) (*http.Response, error) {
		return signedRefundResponse(t, key, http.StatusForbidden, []byte(`{"code":"NOT_ENOUGH","message":"synthetic private detail"}`)), nil
	})
	_, err := provider.CreateRefund(context.Background(), refundRequestFixture())
	class, code := payment.ProviderFailureMetadata(err)
	if class != payment.ProviderFailureRejected || code != "NOT_ENOUGH" || strings.Contains(err.Error(), "synthetic private detail") {
		t.Fatalf("failure mapping %v", err)
	}
}
