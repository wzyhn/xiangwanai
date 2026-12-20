package wechatpay

import (
	"context"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/refund"
)

func signedRefundNotification(t *testing.T, key *rsa.PrivateKey, now time.Time, status refund.ProviderStatus, mutate func(map[string]any)) (*http.Request, []byte) {
	t.Helper()
	request := refundRequestFixture()
	resource := refundResponseFixture(request)
	delete(resource, "status")
	delete(resource["amount"].(map[string]any), "currency")
	resource["mchid"] = request.MerchantID
	resource["refund_status"] = string(status)
	resource["user_received_account"] = "synthetic-sensitive-account"
	if status == refund.ProviderSuccess {
		resource["success_time"] = now.Add(-time.Minute).Format(time.RFC3339)
	}
	if mutate != nil {
		mutate(resource)
	}
	plaintext, err := json.Marshal(resource)
	if err != nil {
		t.Fatal(err)
	}
	body, err := json.Marshal(map[string]any{"id": "EV-REFUND-01", "create_time": now.Format(time.RFC3339),
		"resource_type": "encrypt-resource", "event_type": "REFUND." + string(status), "summary": "synthetic refund",
		"resource": map[string]any{"algorithm": "AEAD_AES_256_GCM", "original_type": "refund",
			"ciphertext": encryptNotificationResource(t, testNotificationAPIv3Key, plaintext), "nonce": "notify-nonce", "associated_data": "transaction"}})
	if err != nil {
		t.Fatal(err)
	}
	response := signedRefundResponse(t, key, 200, body)
	httpRequest := httptest.NewRequest(http.MethodPost, request.NotifyURL, strings.NewReader(string(body)))
	httpRequest.Header = response.Header.Clone()
	_ = response.Body.Close()
	return httpRequest, body
}

func TestRefundNotificationVerifiesDocumentedCurrencyOmissionAndAllTerminalEvents(t *testing.T) {
	key := mustNotificationRSAKey(t)
	decoder, err := NewRefundNotificationDecoder(NotificationConfig{
		AppID: testNotificationAppID, MerchantID: testNotificationMerchant, APIv3Key: testNotificationAPIv3Key,
		WeChatPayPublicKeyID: testNotificationPublicID, WeChatPayPublicKey: &key.PublicKey})
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC().Truncate(time.Second)
	for _, status := range []refund.ProviderStatus{refund.ProviderSuccess, refund.ProviderClosed, refund.ProviderAbnormal} {
		t.Run(string(status), func(t *testing.T) {
			request, raw := signedRefundNotification(t, key, now, status, nil)
			result, err := decoder.Decode(context.Background(), request)
			if err != nil {
				t.Fatal(err)
			}
			digest := sha256.Sum256(raw)
			if result.Refund.Status != status || result.Refund.Currency != "CNY" || result.PayloadDigest != hex.EncodeToString(digest[:]) || refund.ValidateProviderResult(result.Refund, refundRequestFixture()) != nil {
				t.Fatalf("bad projection %+v", result)
			}
			encoded, err := json.Marshal(result)
			if err != nil {
				t.Fatal(err)
			}
			if strings.Contains(string(encoded), "synthetic-sensitive-account") {
				t.Fatal("unnecessary account data crossed verification boundary")
			}
		})
	}
}

func TestRefundNotificationRejectsWrongMerchantTamperingAndUnsupportedEvents(t *testing.T) {
	key := mustNotificationRSAKey(t)
	decoder, err := NewRefundNotificationDecoder(NotificationConfig{
		AppID: testNotificationAppID, MerchantID: testNotificationMerchant, APIv3Key: testNotificationAPIv3Key,
		WeChatPayPublicKeyID: testNotificationPublicID, WeChatPayPublicKey: &key.PublicKey})
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC().Truncate(time.Second)
	for _, test := range []struct {
		name   string
		status refund.ProviderStatus
		mutate func(map[string]any)
		tamper bool
	}{
		{"merchant", refund.ProviderSuccess, func(p map[string]any) { p["mchid"] = "1900000110" }, false},
		{"currency", refund.ProviderSuccess, func(p map[string]any) { p["amount"].(map[string]any)["currency"] = "USD" }, false},
		{"success without time", refund.ProviderSuccess, func(p map[string]any) { delete(p, "success_time") }, false},
		{"missing transaction", refund.ProviderSuccess, func(p map[string]any) { delete(p, "transaction_id") }, false},
		{"unknown status", refund.ProviderStatus("OTHER"), nil, false},
		{"processing event", refund.ProviderProcessing, nil, false},
		{"tampered body", refund.ProviderSuccess, nil, true},
	} {
		t.Run(test.name, func(t *testing.T) {
			request, body := signedRefundNotification(t, key, now, test.status, test.mutate)
			if test.tamper {
				request.Body = io.NopCloser(strings.NewReader(string(body) + " "))
			}
			if _, err := decoder.Decode(context.Background(), request); err == nil {
				t.Fatal("accepted invalid notification")
			}
		})
	}
	for _, body := range []string{`{}`, `{"resource":null}`, strings.Repeat(" ", 64*1024+1)} {
		request := httptest.NewRequest(http.MethodPost, "/refund", strings.NewReader(body))
		if _, err := decoder.Decode(context.Background(), request); err == nil {
			t.Fatal("accepted malformed or oversized body")
		}
	}
}
