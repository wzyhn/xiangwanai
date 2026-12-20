package xiangwanruntime

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/refund"
	"github.com/google/uuid"
)

type RefundFundingConfig struct {
	Enabled      bool
	Endpoint     string
	PublicKey    ed25519.PublicKey
	BearerToken  string
	OldFundsFlow bool
	NotifyURL    string
}

const (
	RefundEnabledEnv          = "XIANGWAN_AUTOMATIC_REFUND_ENABLED"
	RefundFundingEndpointEnv  = "XIANGWAN_REFUND_FUNDING_ENDPOINT"
	RefundFundingPublicKeyEnv = "XIANGWAN_REFUND_FUNDING_PUBLIC_KEY"
	RefundFundingTokenEnv     = "XIANGWAN_REFUND_FUNDING_TOKEN"
	RefundOldFundsFlowEnv     = "XIANGWAN_REFUND_OLD_FUNDS_FLOW"
	RefundNotifyURLEnv        = "XIANGWAN_REFUND_NOTIFY_URL"
)

func loadRefundFundingConfig(lookup EnvironmentLookup) (RefundFundingConfig, error) {
	var c RefundFundingConfig
	enabled, _ := lookup(RefundEnabledEnv)
	if enabled != "" && enabled != "true" && enabled != "false" {
		return c, configError(RefundEnabledEnv)
	}
	c.Enabled = enabled == "true"
	c.Endpoint, _ = lookup(RefundFundingEndpointEnv)
	c.BearerToken, _ = lookup(RefundFundingTokenEnv)
	c.NotifyURL, _ = lookup(RefundNotifyURLEnv)
	key, _ := lookup(RefundFundingPublicKeyEnv)
	old, _ := lookup(RefundOldFundsFlowEnv)
	if old != "" && old != "true" && old != "false" {
		return c, configError(RefundOldFundsFlowEnv)
	}
	c.OldFundsFlow = old == "true"
	if key != "" {
		decoded, err := base64.StdEncoding.Strict().DecodeString(key)
		if err != nil || len(decoded) != ed25519.PublicKeySize {
			return c, configError(RefundFundingPublicKeyEnv)
		}
		c.PublicKey = ed25519.PublicKey(decoded)
	}
	if !validRefundFundingConfig(c) {
		return c, configError(RefundFundingEndpointEnv)
	}
	return c, nil
}
func validRefundNotifyURL(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && u.Scheme == "https" && u.Hostname() != "" && u.User == nil && u.RawQuery == "" && !u.ForceQuery && u.Fragment == "" && u.Path == "/api/v1/xiangwan/integrations/wechat-pay/refund-notifications" && raw == strings.TrimSpace(raw)
}
func validRefundFundingConfig(c RefundFundingConfig) bool {
	if c.Endpoint == "" && len(c.PublicKey) == 0 && c.BearerToken == "" {
		return c.Endpoint == "" && len(c.PublicKey) == 0 && c.BearerToken == "" && !c.OldFundsFlow && (c.NotifyURL == "" || validRefundNotifyURL(c.NotifyURL))
	}
	u, err := url.Parse(c.Endpoint)
	if err != nil || c.Endpoint != strings.TrimSpace(c.Endpoint) || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || len(c.PublicKey) != ed25519.PublicKeySize || (c.NotifyURL != "" && !validRefundNotifyURL(c.NotifyURL)) || len(c.BearerToken) < 32 || len(c.BearerToken) > 512 {
		return false
	}
	for _, r := range c.BearerToken {
		if r < 33 || r > 126 {
			return false
		}
	}
	return true
}

type unavailableRefundFunding struct{}

func (unavailableRefundFunding) CheckRefundFunding(context.Context, refund.Execution) (refund.FundingEvidence, error) {
	return refund.FundingEvidence{}, refund.ErrFundingUnavailable
}

// A merchant-owned integration must sign fresh facts from a documented,
// authorized funds source. This adapter never treats a day boundary, browser
// balance, service-provider-only endpoint, or API success as such evidence.
type signedRefundFunding struct {
	db                 *sql.DB
	tenant, generation uuid.UUID
	config             RefundFundingConfig
	client             *http.Client
	now                func() time.Time
}
type fundingInquiry struct {
	Nonce                      uuid.UUID `json:"nonce"`
	CaseID                     uuid.UUID `json:"case_id"`
	OrderID                    uuid.UUID `json:"order_id"`
	OperationID                uuid.UUID `json:"operation_id"`
	MerchantConfigGenerationID uuid.UUID `json:"merchant_config_generation_id"`
	MerchantID                 string    `json:"merchant_id"`
	OutTradeNo                 string    `json:"out_trade_no"`
	TransactionID              string    `json:"transaction_id"`
	RefundCents                int64     `json:"refund_cents"`
	Currency                   string    `json:"currency"`
	FundsFlow                  string    `json:"funds_flow"`
}
type fundingProof struct {
	fundingInquiry
	Settlement        refund.SettlementStatus `json:"settlement"`
	AvailableCents    int64                   `json:"available_cents"`
	ObservedAt        time.Time               `json:"observed_at"`
	EvidenceReference string                  `json:"evidence_reference"`
}

func newRefundFunding(db *sql.DB, tenant, generation uuid.UUID, c RefundFundingConfig) (refund.FundingPort, error) {
	if !validRefundFundingConfig(c) {
		return nil, ErrInvalidRuntimeConfig
	}
	if !c.Enabled {
		return unavailableRefundFunding{}, nil
	}
	if c.Endpoint == "" {
		return weChatDefaultRefundFunding{}, nil
	}
	return &signedRefundFunding{db: db, tenant: tenant, generation: generation, config: c, now: time.Now, client: &http.Client{Timeout: 5 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}, nil
}
func (p *signedRefundFunding) CheckRefundFunding(ctx context.Context, e refund.Execution) (refund.FundingEvidence, error) {
	var zero refund.FundingEvidence
	if p == nil || p.db == nil || ctx == nil || e.TenantID != p.tenant || e.CaseID == uuid.Nil || e.OrderID == uuid.Nil || e.OperationID == uuid.Nil || e.MerchantConfigGenerationID == uuid.Nil {
		return zero, refund.ErrFundingUnavailable
	}
	nonce := uuid.New()
	flow := "new"
	if p.config.OldFundsFlow {
		flow = "old"
	}
	requestPayload := fundingInquiry{Nonce: nonce, CaseID: e.CaseID, OrderID: e.OrderID, OperationID: e.OperationID, MerchantConfigGenerationID: e.MerchantConfigGenerationID, MerchantID: e.Request.MerchantID, OutTradeNo: e.Request.OutTradeNo, TransactionID: e.Request.TransactionID, RefundCents: e.Request.RefundCents, Currency: refund.Currency, FundsFlow: flow}
	raw, err := json.Marshal(requestPayload)
	if err != nil {
		return zero, refund.ErrFundingUnavailable
	}
	request, err := http.NewRequestWithContext(ctx, "POST", p.config.Endpoint, bytes.NewReader(raw))
	if err != nil {
		return zero, refund.ErrFundingUnavailable
	}
	request.Header.Set("Authorization", "Bearer "+p.config.BearerToken)
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Accept", "application/json")
	response, err := p.client.Do(request)
	if err != nil {
		return zero, refund.ErrFundingUnavailable
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK || len(response.Header.Values("X-Xiangwan-Funding-Signature")) != 1 {
		return zero, refund.ErrFundingUnavailable
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, 8193))
	if err != nil || len(body) == 0 || len(body) > 8192 {
		return zero, refund.ErrFundingUnavailable
	}
	signature, err := base64.StdEncoding.Strict().DecodeString(response.Header.Get("X-Xiangwan-Funding-Signature"))
	if err != nil || !ed25519.Verify(p.config.PublicKey, body, signature) {
		return zero, refund.ErrFundingUnavailable
	}
	var proof fundingProof
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.DisallowUnknownFields()
	if err = decoder.Decode(&proof); err != nil || decoder.Decode(new(any)) != io.EOF {
		return zero, refund.ErrFundingUnavailable
	}
	if proof.Nonce != nonce || proof.CaseID != e.CaseID || proof.OrderID != e.OrderID || proof.OperationID != e.OperationID || proof.MerchantConfigGenerationID != e.MerchantConfigGenerationID || proof.MerchantID != e.Request.MerchantID || proof.OutTradeNo != e.Request.OutTradeNo || proof.TransactionID != e.Request.TransactionID || proof.RefundCents != e.Request.RefundCents || proof.Currency != refund.Currency || proof.FundsFlow != flow {
		return zero, refund.ErrFundingUnavailable
	}
	now := p.now().UTC()
	evidence := refund.FundingEvidence{MerchantID: proof.MerchantID, OutTradeNo: proof.OutTradeNo, FundsFlow: proof.FundsFlow, Settlement: proof.Settlement, AvailableCents: proof.AvailableCents, ObservedAt: proof.ObservedAt, EvidenceReference: proof.EvidenceReference}
	if err = refund.CheckFunding(evidence, e.Request, now); err != nil && !errors.Is(err, refund.ErrInsufficientFunds) {
		return zero, refund.ErrFundingUnavailable
	}
	tx, err := p.db.BeginTx(ctx, nil)
	if err != nil {
		return zero, refund.ErrFundingUnavailable
	}
	defer func() { _ = tx.Rollback() }()
	var epoch int64
	if err = tx.QueryRowContext(ctx, `SELECT write_epoch FROM xiangwan_runtime_generations WHERE singleton_id=1 AND scope_key='wq-xiangwan' AND tenant_id=$1 AND active_generation_id=$2 AND write_epoch>0 AND bootstrap_completed_at IS NOT NULL FOR SHARE`, p.tenant, p.generation).Scan(&epoch); err != nil {
		return zero, refund.ErrFundingUnavailable
	}
	fingerprint := sha256.Sum256(p.config.PublicKey)
	_, err = tx.ExecContext(ctx, `INSERT INTO xiangwan_refund_funding_proofs(tenant_id,nonce,case_id,order_id,operation_id,merchant_config_generation_id,payload_bytes,signature,key_fingerprint,observed_at,verified_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, p.tenant, nonce, e.CaseID, e.OrderID, e.OperationID, e.MerchantConfigGenerationID, body, signature, hex.EncodeToString(fingerprint[:]), proof.ObservedAt, now)
	if err != nil {
		return zero, refund.ErrFundingUnavailable
	}
	if err = tx.Commit(); err != nil {
		return zero, refund.ErrFundingUnavailable
	}
	evidence.EvidenceReference = "funding-proof:" + nonce.String()
	return evidence, nil
}

// WeChat's documented default funding selection requires no separate balance
// gateway. NOT_ENOUGH remains retryable and a successful response is queried
// or confirmed by its signed notification before local cash completion.
type weChatDefaultRefundFunding struct{}

func (weChatDefaultRefundFunding) CheckRefundFunding(ctx context.Context, e refund.Execution) (refund.FundingEvidence, error) {
	if ctx == nil || e.TenantID == uuid.Nil || e.CaseID == uuid.Nil || e.OrderID == uuid.Nil ||
		refund.ValidateProviderRequest(e.Request) != nil || e.Request.FundsAccount != "" {
		return refund.FundingEvidence{}, refund.ErrFundingUnavailable
	}
	return refund.FundingEvidence{Source: refund.FundingSourceWeChatDefault, MerchantID: e.Request.MerchantID,
		OutTradeNo: e.Request.OutTradeNo, ObservedAt: time.Now().UTC(), EvidenceReference: "wechat-refund-default-account"}, nil
}
