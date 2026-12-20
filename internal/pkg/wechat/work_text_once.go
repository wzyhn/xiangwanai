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

// ErrWorkTextUnavailable deliberately contains neither provider diagnostics nor
// request URLs, which contain the access token or application secret.
var ErrWorkTextUnavailable = errors.New("wechat: fixed work text review unavailable")

// MsgSecCheckOnce is the opt-in fixed-work transport. It makes at most one
// moderation POST, including when the token is rejected or the reply is lost.
// Existing callers of MsgSecCheck retain their legacy behavior. The caller
// durably claims the original unit before calling and never retries Submit.
func (m *MiniApp) MsgSecCheckOnce(ctx context.Context, appID, appSecret string, in MsgSecCheckRequest) (*MsgSecCheckResponse, error) {
	return m.msgSecCheckSingle(ctx, appID, appSecret, in, false)
}

// MsgSecCheckPublication sends one strict synchronous check for this explicit
// publication confirmation. A later user confirmation has its own attempt.
func (m *MiniApp) MsgSecCheckPublication(ctx context.Context, appID, appSecret string, in MsgSecCheckRequest) (*MsgSecCheckResponse, error) {
	return m.msgSecCheckSingle(ctx, appID, appSecret, in, true)
}

func (m *MiniApp) msgSecCheckSingle(ctx context.Context, appID, appSecret string, in MsgSecCheckRequest, sendContentLength bool) (*MsgSecCheckResponse, error) {
	if m == nil || m.httpClient == nil || ctx == nil || ctx.Err() != nil ||
		!workTextIdentifier(appID, 128) || !workTextIdentifier(appSecret, 256) ||
		!workTextIdentifier(in.OpenID, 128) || in.Version != 2 || in.Scene != 3 ||
		in.Title != "" || in.Nickname != "" || in.Signature != "" ||
		len(in.Content) > 8000 || !utf8.ValidString(in.Content) || strings.ContainsRune(in.Content, 0) ||
		strings.TrimSpace(in.Content) == "" || len(utf16.Encode([]rune(in.Content))) > 2000 {
		return nil, ErrWorkTextUnavailable
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	// Copy the client; changing redirect/cookie behavior must not mutate the
	// client shared by existing QR, login or legacy moderation callers.
	client := *m.httpClient
	client.CheckRedirect = rejectWechatRedirect
	client.Jar = nil
	if client.Timeout <= 0 || client.Timeout > 10*time.Second {
		client.Timeout = 10 * time.Second
	}
	token, err := m.strictAccessToken(ctx, &client, appID, appSecret)
	if err != nil {
		return nil, ErrWorkTextUnavailable
	}
	var payload bytes.Buffer
	encoder := json.NewEncoder(&payload)
	encoder.SetEscapeHTML(false)
	if encoder.Encode(in) != nil {
		return nil, ErrWorkTextUnavailable
	}
	endpoint := url.URL{Scheme: "https", Host: "api.weixin.qq.com", Path: "/wxa/msg_sec_check"}
	endpoint.RawQuery = url.Values{"access_token": {token}}.Encode()
	// A non-replayable request body also prevents the standard transport from
	// automatically replaying this POST after a broken reused connection.
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint.String(), io.NopCloser(bytes.NewReader(payload.Bytes())))
	if err != nil {
		return nil, ErrWorkTextUnavailable
	}
	// WeChat requires a fixed-length body for Tree publication. Setting the
	// byte count keeps GetBody nil so Go cannot reconstruct the POST body.
	if sendContentLength {
		req.ContentLength = int64(payload.Len())
	}
	req.Header.Set("Content-Type", "application/json")
	applyRequestIDHeader(req)
	raw, err := workTextResponse(&client, req)
	if err != nil {
		return nil, ErrWorkTextUnavailable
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
		return nil, ErrWorkTextUnavailable
	}
	if *decoded.ErrCode == 40001 || *decoded.ErrCode == 42001 {
		// This original unit is never resubmitted. Only a later independent unit
		// may fetch a fresh token. An old reply cannot delete a newer cached token.
		m.invalidateAccessToken(appID, token)
	}
	if *decoded.ErrCode != 0 ||
		decoded.Result == nil || decoded.Result.Suggest == nil || decoded.Result.Label == nil ||
		decoded.TraceID == nil || !workTextIdentifier(*decoded.TraceID, 256) {
		return nil, ErrWorkTextUnavailable
	}
	switch *decoded.Result.Suggest {
	case "pass", "review", "risky":
	default:
		return nil, ErrWorkTextUnavailable
	}
	return &MsgSecCheckResponse{Result: ContentSafetyResult{Suggest: *decoded.Result.Suggest, Label: *decoded.Result.Label}, TraceID: *decoded.TraceID}, nil
}

func (m *MiniApp) strictAccessToken(ctx context.Context, client *http.Client, appID, secret string) (string, error) {
	now := time.Now().UTC()
	m.mu.Lock()
	cached, ok := m.tokens[appID]
	m.mu.Unlock()
	if ok && workTextIdentifier(cached.value, 2048) && now.Before(cached.expiresAt) {
		return cached.value, nil
	}
	endpoint := url.URL{Scheme: "https", Host: "api.weixin.qq.com", Path: "/cgi-bin/token"}
	endpoint.RawQuery = url.Values{"grant_type": {"client_credential"}, "appid": {appID}, "secret": {secret}}.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint.String(), nil)
	if err != nil {
		return "", ErrWorkTextUnavailable
	}
	applyRequestIDHeader(req)
	raw, err := workTextResponse(client, req)
	if err != nil {
		return "", ErrWorkTextUnavailable
	}
	var decoded struct {
		AccessToken *string `json:"access_token"`
		ExpiresIn   *int64  `json:"expires_in"`
		ErrCode     *int    `json:"errcode"`
	}
	if workTextDecode(raw, &decoded) != nil || decoded.ErrCode != nil && *decoded.ErrCode != 0 ||
		decoded.AccessToken == nil || !workTextIdentifier(*decoded.AccessToken, 2048) ||
		decoded.ExpiresIn == nil || *decoded.ExpiresIn <= 120 || *decoded.ExpiresIn > 86400 {
		return "", ErrWorkTextUnavailable
	}
	m.mu.Lock()
	if m.tokens == nil {
		m.tokens = make(map[string]cachedAccessToken)
	}
	m.tokens[appID] = cachedAccessToken{value: *decoded.AccessToken, expiresAt: now.Add(time.Duration(*decoded.ExpiresIn-120) * time.Second)}
	m.mu.Unlock()
	return *decoded.AccessToken, nil
}

func workTextResponse(client *http.Client, req *http.Request) ([]byte, error) {
	resp, err := client.Do(req)
	if err != nil {
		return nil, ErrWorkTextUnavailable
	}
	if resp == nil || resp.Body == nil {
		return nil, ErrWorkTextUnavailable
	}
	raw, readErr := io.ReadAll(io.LimitReader(resp.Body, (64<<10)+1))
	closeErr := resp.Body.Close()
	if resp.StatusCode != http.StatusOK || readErr != nil || closeErr != nil || len(raw) > 64<<10 {
		return nil, ErrWorkTextUnavailable
	}
	return raw, nil
}

func workTextIdentifier(value string, limit int) bool {
	if len(value) == 0 || len(value) > limit {
		return false
	}
	for _, c := range value {
		if c < 33 || c > 126 {
			return false
		}
	}
	return true
}

// Provider responses may add fields, but ambiguous names, duplicate keys,
// invalid Unicode, multiple roots and incomplete JSON never become success.
func workTextDecode(raw []byte, target any) error {
	if decodeProviderJSONObject(raw, target, true) != nil {
		return ErrWorkTextUnavailable
	}
	return nil
}
