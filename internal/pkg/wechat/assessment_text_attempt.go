package wechat

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf16"
	"unicode/utf8"
)

type AssessmentAttemptFailureKind string

const (
	AssessmentAttemptMisconfigured   AssessmentAttemptFailureKind = "misconfigured"
	AssessmentAttemptNotSent         AssessmentAttemptFailureKind = "not_sent"
	AssessmentAttemptRateLimited     AssessmentAttemptFailureKind = "rate_limited"
	AssessmentAttemptUnauthorized    AssessmentAttemptFailureKind = "unauthorized"
	AssessmentAttemptInvalidResponse AssessmentAttemptFailureKind = "invalid_response"
	AssessmentAttemptOutcomeUnknown  AssessmentAttemptFailureKind = "outcome_unknown"
)

// AssessmentAttemptFailure excludes request URLs, credentials, raw provider
// diagnostics and transport causes. OutcomeUnknown never asserts that the
// moderation POST did not reach the provider.
type AssessmentAttemptFailure struct{ kind AssessmentAttemptFailureKind }

func (e *AssessmentAttemptFailure) Error() string {
	return "wechat: assessment attempt unavailable"
}

func AssessmentAttemptFailureKindOf(err error) (AssessmentAttemptFailureKind, bool) {
	var failure *AssessmentAttemptFailure
	if !errors.As(err, &failure) || failure == nil {
		return "", false
	}
	return failure.kind, true
}

func assessmentAttemptFailure(kind AssessmentAttemptFailureKind) error {
	return &AssessmentAttemptFailure{kind: kind}
}

// AssessmentTextReadiness checks only local transport/configuration state.
// It does not fetch a token or issue any network request.
func (m *MiniApp) AssessmentTextReadiness(appID, appSecret string) error {
	if m == nil || m.httpClient == nil || !workTextIdentifier(appID, 128) || !workTextIdentifier(appSecret, 256) {
		return assessmentAttemptFailure(AssessmentAttemptMisconfigured)
	}
	return nil
}

// MsgSecCheckAssessmentAttempt is a distinct ADR-037 transport. Its caller
// must first commit an encrypted pending assessment and claim a durable
// outbox attempt. Each call issues at most one non-replayable moderation POST;
// further bounded attempts are explicitly scheduled by that assessment's
// Gate. This does not alter MsgSecCheckOnce's never-retry original-unit contract.
func (m *MiniApp) MsgSecCheckAssessmentAttempt(ctx context.Context, appID, appSecret string, in MsgSecCheckRequest) (*MsgSecCheckResponse, error) {
	if m.AssessmentTextReadiness(appID, appSecret) != nil || ctx == nil ||
		!workTextIdentifier(in.OpenID, 128) || in.Version != 2 || in.Scene != 3 ||
		in.Title != "" || in.Nickname != "" || in.Signature != "" ||
		len(in.Content) > 8000 || !utf8.ValidString(in.Content) || strings.ContainsRune(in.Content, 0) ||
		strings.TrimSpace(in.Content) == "" || len(utf16.Encode([]rune(in.Content))) > 2000 {
		return nil, assessmentAttemptFailure(AssessmentAttemptMisconfigured)
	}
	if ctx.Err() != nil {
		return nil, assessmentAttemptFailure(AssessmentAttemptNotSent)
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	client := *m.httpClient
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	client.Jar = nil
	if client.Timeout <= 0 || client.Timeout > 10*time.Second {
		client.Timeout = 10 * time.Second
	}
	// Token acquisition alone is not a moderation submission. These bounded
	// parsing/cache helpers are shared; the fixed-work POST entry point is not.
	token, err := m.strictAccessToken(ctx, &client, appID, appSecret)
	if err != nil {
		return nil, assessmentAttemptFailure(AssessmentAttemptNotSent)
	}
	var payload bytes.Buffer
	encoder := json.NewEncoder(&payload)
	encoder.SetEscapeHTML(false)
	if encoder.Encode(in) != nil || ctx.Err() != nil {
		return nil, assessmentAttemptFailure(AssessmentAttemptNotSent)
	}
	endpoint := url.URL{Scheme: "https", Host: "api.weixin.qq.com", Path: "/wxa/msg_sec_check"}
	endpoint.RawQuery = url.Values{"access_token": {token}}.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint.String(), io.NopCloser(bytes.NewReader(payload.Bytes())))
	if err != nil {
		return nil, assessmentAttemptFailure(AssessmentAttemptNotSent)
	}
	req.Header.Set("Content-Type", "application/json")
	applyRequestIDHeader(req)
	resp, err := client.Do(req)
	if err != nil || resp == nil || resp.Body == nil {
		return nil, assessmentAttemptFailure(AssessmentAttemptOutcomeUnknown)
	}
	raw, readErr := io.ReadAll(io.LimitReader(resp.Body, (64<<10)+1))
	closeErr := resp.Body.Close()
	if resp.StatusCode == http.StatusTooManyRequests {
		return nil, assessmentAttemptFailure(AssessmentAttemptRateLimited)
	}
	if resp.StatusCode != http.StatusOK || readErr != nil || closeErr != nil || len(raw) > 64<<10 {
		return nil, assessmentAttemptFailure(AssessmentAttemptOutcomeUnknown)
	}
	var decoded struct {
		ErrCode *int `json:"errcode"`
		Result  *struct {
			Suggest *string `json:"suggest"`
			Label   *int    `json:"label"`
		} `json:"result"`
		TraceID *string `json:"trace_id"`
	}
	if workTextDecode(raw, &decoded) != nil || decoded.ErrCode == nil {
		return nil, assessmentAttemptFailure(AssessmentAttemptInvalidResponse)
	}
	if *decoded.ErrCode == 40001 || *decoded.ErrCode == 42001 {
		m.mu.Lock()
		if cached, ok := m.tokens[appID]; ok && cached.value == token {
			delete(m.tokens, appID)
		}
		m.mu.Unlock()
		return nil, assessmentAttemptFailure(AssessmentAttemptUnauthorized)
	}
	if *decoded.ErrCode != 0 {
		return nil, assessmentAttemptFailure(AssessmentAttemptOutcomeUnknown)
	}
	if decoded.Result == nil || decoded.Result.Suggest == nil || decoded.Result.Label == nil ||
		decoded.TraceID == nil || !workTextIdentifier(*decoded.TraceID, 256) {
		return nil, assessmentAttemptFailure(AssessmentAttemptInvalidResponse)
	}
	switch *decoded.Result.Suggest {
	case "pass", "review", "risky":
	default:
		return nil, assessmentAttemptFailure(AssessmentAttemptInvalidResponse)
	}
	return &MsgSecCheckResponse{Result: ContentSafetyResult{Suggest: *decoded.Result.Suggest, Label: *decoded.Result.Label}, TraceID: *decoded.TraceID}, nil
}
