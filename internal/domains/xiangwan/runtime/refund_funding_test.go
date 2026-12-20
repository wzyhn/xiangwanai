package xiangwanruntime

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"testing"
	"time"

	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/refund"
	"github.com/google/uuid"
)

type fundingRoundTripper func(*http.Request) (*http.Response, error)

func (f fundingRoundTripper) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func TestFundingGatewayRejectsUnsignedReboundAndStaleFacts(t *testing.T) {
	public, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	tenant, generation := uuid.New(), uuid.New()
	execution := refund.Execution{TenantID: tenant, CaseID: uuid.New(), OrderID: uuid.New(), OperationID: uuid.New(), MerchantConfigGenerationID: uuid.New(), Request: refund.ProviderRequest{MerchantID: "1900000109", OutTradeNo: "test-order", TransactionID: "wx-transaction", RefundCents: 100, TotalCents: 100}}
	for _, name := range []string{"signature", "nonce", "merchant", "amount", "currency", "stale", "future", "missing flow", "oversize", "redirect"} {
		t.Run(name, func(t *testing.T) {
			p := &signedRefundFunding{db: &sql.DB{}, tenant: tenant, generation: generation, now: func() time.Time { return now }, config: RefundFundingConfig{Endpoint: "https://funding.example/evidence", BearerToken: "synthetic-token", PublicKey: public}}
			p.client = &http.Client{Transport: fundingRoundTripper(func(r *http.Request) (*http.Response, error) {
				b, _ := io.ReadAll(r.Body)
				var inquiry fundingInquiry
				if e := json.Unmarshal(b, &inquiry); e != nil {
					t.Fatal(e)
				}
				var fields map[string]any
				_ = json.Unmarshal(b, &fields)
				if _, ok := fields["available_cents"]; ok {
					t.Fatal("inquiry invented financial facts")
				}
				proof := fundingProof{fundingInquiry: inquiry, Settlement: refund.SettlementSettled, AvailableCents: 100, ObservedAt: now, EvidenceReference: "fixture"}
				switch name {
				case "nonce":
					proof.Nonce = uuid.New()
				case "merchant":
					proof.MerchantID = "other"
				case "amount":
					proof.RefundCents++
				case "currency":
					proof.Currency = "USD"
				case "stale":
					proof.ObservedAt = now.Add(-2 * time.Minute)
				case "future":
					proof.ObservedAt = now.Add(time.Second)
				case "missing flow":
					proof.FundsFlow = ""
				}
				body, _ := json.Marshal(proof)
				if name == "oversize" {
					body = bytes.Repeat([]byte("x"), 8193)
				}
				signature := ed25519.Sign(private, body)
				if name == "signature" {
					signature[0] ^= 1
				}
				status := 200
				if name == "redirect" {
					status = 302
				}
				return &http.Response{StatusCode: status, Header: http.Header{"X-Xiangwan-Funding-Signature": []string{base64.StdEncoding.EncodeToString(signature)}}, Body: io.NopCloser(bytes.NewReader(body))}, nil
			})}
			if _, e := p.CheckRefundFunding(context.Background(), execution); !errors.Is(e, refund.ErrFundingUnavailable) {
				t.Fatalf("untrusted funds accepted: %v", e)
			}
		})
	}
}

func TestRefundFundingCanRetainConfigurationWhileApprovalsArePaused(t *testing.T) {
	values := map[string]string{
		RefundEnabledEnv: "false", RefundFundingEndpointEnv: "https://merchant.example/funding",
		RefundFundingPublicKeyEnv: base64.StdEncoding.EncodeToString(make([]byte, ed25519.PublicKeySize)),
		RefundFundingTokenEnv:     "synthetic-server-token-for-config-only", RefundOldFundsFlowEnv: "true",
	}
	lookup := func(key string) (string, bool) { value, ok := values[key]; return value, ok }
	config, err := loadRefundFundingConfig(lookup)
	if err != nil || config.Enabled || config.NotifyURL != "" {
		t.Fatalf("paused configuration rejected: %+v %v", config, err)
	}
	port, err := newRefundFunding(&sql.DB{}, uuid.New(), uuid.New(), config)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := port.CheckRefundFunding(context.Background(), refund.Execution{}); !errors.Is(err, refund.ErrFundingUnavailable) {
		t.Fatal("paused configuration enabled a new financial request")
	}
	values[RefundEnabledEnv] = "true"
	config, err = loadRefundFundingConfig(lookup)
	if err != nil || !config.Enabled || config.NotifyURL != "" {
		t.Fatalf("default callback URL cannot be derived: %+v %v", config, err)
	}
}

func TestRefundFundingDefaultsToWeChatWithoutASeparateGateway(t *testing.T) {
	values := map[string]string{RefundEnabledEnv: "true"}
	config, err := loadRefundFundingConfig(func(key string) (string, bool) { v, ok := values[key]; return v, ok })
	if err != nil || !config.Enabled {
		t.Fatalf("ordinary merchant cannot enable provider funding: %v", err)
	}
	port, err := newRefundFunding(&sql.DB{}, uuid.New(), uuid.New(), config)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	e := refund.Execution{TenantID: uuid.New(), CaseID: uuid.New(), OrderID: uuid.New(),
		Request: refund.ProviderRequest{MerchantID: "1900000109", OutTradeNo: "paid-order", TransactionID: "paid-transaction",
			OutRefundNo: "same-refund-number", TotalCents: 100, RefundCents: 100, NotifyURL: "https://merchant.example/refund"}}
	proof, err := port.CheckRefundFunding(context.Background(), e)
	if err != nil || proof.Source != refund.FundingSourceWeChatDefault || proof.AvailableCents != 0 || proof.Settlement != "" || proof.ObservedAt.Before(now) {
		t.Fatalf("provider-default funding fabricated a balance: %+v %v", proof, err)
	}
	if err := refund.CheckFunding(proof, e.Request, time.Now().UTC()); err != nil {
		t.Fatal(err)
	}
}
