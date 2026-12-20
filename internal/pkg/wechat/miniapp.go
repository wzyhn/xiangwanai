package wechat

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

// SessionResult is the response from WeChat code2session API.
type SessionResult struct {
	OpenID     string `json:"openid"`
	SessionKey string `json:"session_key"`
	UnionID    string `json:"unionid"`
	ErrCode    int    `json:"errcode"`
	ErrMsg     string `json:"errmsg"`
}

type accessTokenResult struct {
	AccessToken string `json:"access_token"`
	ExpiresIn   int    `json:"expires_in"`
	ErrCode     int    `json:"errcode"`
	ErrMsg      string `json:"errmsg"`
}

type SubscribeMessageDataItem struct {
	Value string `json:"value"`
}

type SubscribeMessageRequest struct {
	ToUser           string                              `json:"touser"`
	TemplateID       string                              `json:"template_id"`
	Page             string                              `json:"page,omitempty"`
	Data             map[string]SubscribeMessageDataItem `json:"data"`
	MiniprogramState string                              `json:"miniprogram_state,omitempty"`
	Lang             string                              `json:"lang,omitempty"`
}

type SubscribeMessageResponse struct {
	ErrCode int    `json:"errcode"`
	ErrMsg  string `json:"errmsg"`
	MsgID   int64  `json:"msgid"`
}

// UnlimitedQRCodeRequest is the request body for getwxacodeunlimit.
type UnlimitedQRCodeRequest struct {
	Scene      string `json:"scene"`
	Page       string `json:"page"`
	CheckPath  bool   `json:"check_path"`
	EnvVersion string `json:"env_version,omitempty"`
	Width      int    `json:"width,omitempty"`
}

type cachedAccessToken struct {
	value     string
	expiresAt time.Time
}

// MiniApp is a WeChat Mini Program client.
type MiniApp struct {
	httpClient        *http.Client
	mu                sync.Mutex
	tokens            map[string]cachedAccessToken
	stableAccessToken bool
}

// NewMiniAppWithStableAccessToken lets independent Xiangwan API/worker
// processes share WeChat's stable credential without invalidating each other.
// Refreshing our local cache always uses the provider's ordinary mode.
func NewMiniAppWithStableAccessToken() *MiniApp {
	client := NewMiniApp()
	client.stableAccessToken = true
	return client
}

// NewMiniApp creates a MiniApp client.
func NewMiniApp() *MiniApp {
	return &MiniApp{
		httpClient: &http.Client{Timeout: 5 * time.Second},
		tokens:     make(map[string]cachedAccessToken),
	}
}

func rejectWechatRedirect(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }

func (m *MiniApp) invalidateAccessToken(appID, token string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if cached, ok := m.tokens[appID]; ok && cached.value == token {
		delete(m.tokens, appID)
	}
}

// Code2Session exchanges a login code for an openid/session_key/unionid.
//
// ctx propagation (PR #101):the request inherits ctx so handler-level
// cancel/timeout aborts the upstream WeChat call instead of letting it
// run to the client's fixed timeout.
func (m *MiniApp) Code2Session(ctx context.Context, appID, appSecret, code string) (*SessionResult, error) {
	ctx = ensureCtx(ctx)
	endpoint := url.URL{
		Scheme: "https",
		Host:   "api.weixin.qq.com",
		Path:   "/sns/jscode2session",
	}
	query := endpoint.Query()
	query.Set("appid", appID)
	query.Set("secret", appSecret)
	query.Set("js_code", code)
	query.Set("grant_type", "authorization_code")
	endpoint.RawQuery = query.Encode()

	httpReq, err := http.NewRequestWithContext(
		ctx,
		http.MethodGet,
		endpoint.String(),
		nil,
	)
	if err != nil {
		return nil, fmt.Errorf("wechat code2session request build failed: %w", err)
	}
	applyRequestIDHeader(httpReq)
	resp, err := m.httpClient.Do(httpReq)
	if err != nil {
		return nil, fmt.Errorf("wechat code2session request failed: %w", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("wechat code2session read body failed: %w", err)
	}

	var result SessionResult
	if err := json.Unmarshal(body, &result); err != nil {
		return nil, fmt.Errorf("wechat code2session unmarshal failed: %w", err)
	}

	if result.ErrCode != 0 {
		return nil, fmt.Errorf("wechat code2session error: %d %s", result.ErrCode, result.ErrMsg)
	}

	return &result, nil
}

// GetUnlimitedQRCode generates a WeChat mini program code image.
func (m *MiniApp) GetUnlimitedQRCode(ctx context.Context, appID, appSecret string, req UnlimitedQRCodeRequest) ([]byte, error) {
	return m.getUnlimitedQRCode(ctx, appID, appSecret, req, true)
}

func (m *MiniApp) getUnlimitedQRCode(ctx context.Context, appID, appSecret string, req UnlimitedQRCodeRequest, retryToken bool) ([]byte, error) {
	ctx = ensureCtx(ctx)
	accessToken, err := m.getAccessToken(ctx, appID, appSecret, false)
	if err != nil {
		return nil, err
	}

	payload, err := json.Marshal(req)
	if err != nil {
		return nil, fmt.Errorf("wechat getwxacodeunlimit marshal failed: %w", err)
	}

	endpoint := url.URL{Scheme: "https", Host: "api.weixin.qq.com", Path: "/wxa/getwxacodeunlimit"}
	endpoint.RawQuery = url.Values{"access_token": {accessToken}}.Encode()
	httpReq, err := http.NewRequestWithContext(
		ctx,
		http.MethodPost,
		endpoint.String(),
		bytes.NewReader(payload),
	)
	if err != nil {
		return nil, fmt.Errorf("wechat getwxacodeunlimit request build failed: %w", err)
	}
	httpReq.Header.Set("Content-Type", "application/json")
	applyRequestIDHeader(httpReq)

	client := *m.httpClient
	client.CheckRedirect = rejectWechatRedirect
	client.Jar = nil
	resp, err := client.Do(httpReq)
	if err != nil {
		return nil, fmt.Errorf("wechat getwxacodeunlimit request failed: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("wechat getwxacodeunlimit returned HTTP %d", resp.StatusCode)
	}
	const maxCodeImageBytes = 2 << 20
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxCodeImageBytes+1))
	if err != nil {
		return nil, fmt.Errorf("wechat getwxacodeunlimit read body failed: %w", err)
	}
	if len(body) > maxCodeImageBytes {
		return nil, fmt.Errorf("wechat getwxacodeunlimit response exceeds size limit")
	}

	if isWechatJSONResponse(resp.Header.Get("Content-Type"), body) {
		var result accessTokenResult
		if err := json.Unmarshal(body, &result); err != nil {
			return nil, fmt.Errorf("wechat getwxacodeunlimit unmarshal failed: %w", err)
		}
		if retryToken && shouldRetryWechatAccessToken(result.ErrCode) {
			refreshedToken, refreshErr := m.getAccessToken(ctx, appID, appSecret, true)
			if refreshErr == nil && refreshedToken != accessToken {
				return m.getUnlimitedQRCode(ctx, appID, appSecret, req, false)
			}
		}
		if result.ErrCode != 0 {
			return nil, fmt.Errorf("wechat getwxacodeunlimit error: %d %s", result.ErrCode, result.ErrMsg)
		}
		return nil, fmt.Errorf("wechat getwxacodeunlimit returned unexpected json response")
	}

	return body, nil
}

func (m *MiniApp) SendSubscribeMessage(ctx context.Context, appID, appSecret string, req SubscribeMessageRequest) (*SubscribeMessageResponse, error) {
	ctx = ensureCtx(ctx)
	var resp SubscribeMessageResponse
	if err := m.postWithAccessToken(ctx, appID, appSecret, "/cgi-bin/message/subscribe/send", req, &resp); err != nil {
		return nil, err
	}
	return &resp, nil
}

// AccessToken reuses the official account-bound token cache for server-owned
// integrations such as xpay. The caller must keep both input credentials and
// the result out of logs, HTTP responses and persisted order snapshots.
func (m *MiniApp) AccessToken(ctx context.Context, appID, appSecret string) (string, error) {
	if ctx == nil || strings.TrimSpace(appID) == "" || strings.TrimSpace(appSecret) == "" {
		return "", fmt.Errorf("wechat token account and context required")
	}
	return m.getAccessToken(ctx, appID, appSecret, false)
}

func (m *MiniApp) getAccessToken(ctx context.Context, appID, appSecret string, forceRefresh bool) (string, error) {
	ctx = ensureCtx(ctx)
	now := time.Now().UTC()

	if !forceRefresh {
		m.mu.Lock()
		if cached, ok := m.tokens[appID]; ok && cached.value != "" && now.Before(cached.expiresAt) {
			m.mu.Unlock()
			return cached.value, nil
		}
		m.mu.Unlock()
	}

	endpoint := url.URL{
		Scheme: "https",
		Host:   "api.weixin.qq.com",
		Path:   "/cgi-bin/token",
	}
	query := endpoint.Query()
	query.Set("grant_type", "client_credential")
	query.Set("appid", appID)
	query.Set("secret", appSecret)
	endpoint.RawQuery = query.Encode()

	httpReq, err := http.NewRequestWithContext(
		ctx,
		http.MethodGet,
		endpoint.String(),
		nil,
	)
	if m.stableAccessToken {
		payload, _ := json.Marshal(struct {
			GrantType    string `json:"grant_type"`
			AppID        string `json:"appid"`
			Secret       string `json:"secret"`
			ForceRefresh bool   `json:"force_refresh"`
		}{"client_credential", appID, appSecret, false})
		httpReq, err = http.NewRequestWithContext(ctx, http.MethodPost,
			"https://api.weixin.qq.com/cgi-bin/stable_token", bytes.NewReader(payload))
		if err == nil {
			httpReq.Header.Set("Content-Type", "application/json")
		}
	}
	if err != nil {
		return "", fmt.Errorf("wechat access_token request build failed: %w", sanitizeWechatRequestError(err))
	}
	applyRequestIDHeader(httpReq)
	resp, err := m.httpClient.Do(httpReq)
	if err != nil {
		return "", fmt.Errorf("wechat access_token request failed: %w", sanitizeWechatRequestError(err))
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return "", fmt.Errorf("wechat access_token read body failed: %w", err)
	}

	var result accessTokenResult
	if err := json.Unmarshal(body, &result); err != nil {
		return "", fmt.Errorf("wechat access_token unmarshal failed: %w", err)
	}
	if result.ErrCode != 0 {
		return "", &APIError{Operation: "access_token", Code: result.ErrCode}
	}
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("wechat access_token HTTP status: %d", resp.StatusCode)
	}
	if strings.TrimSpace(result.AccessToken) == "" {
		return "", fmt.Errorf("wechat access_token missing access_token")
	}

	expiresIn := time.Duration(result.ExpiresIn) * time.Second
	if expiresIn <= 0 {
		expiresIn = 2 * time.Hour
	}
	cacheTTL := expiresIn - 2*time.Minute
	if cacheTTL <= 0 {
		cacheTTL = expiresIn / 2
	}
	expiresAt := now.Add(cacheTTL)

	m.mu.Lock()
	m.tokens[appID] = cachedAccessToken{
		value:     strings.TrimSpace(result.AccessToken),
		expiresAt: expiresAt,
	}
	m.mu.Unlock()

	return strings.TrimSpace(result.AccessToken), nil
}

func isWechatJSONResponse(contentType string, body []byte) bool {
	if strings.Contains(strings.ToLower(strings.TrimSpace(contentType)), "application/json") {
		return true
	}
	trimmed := bytes.TrimSpace(body)
	return len(trimmed) > 0 && trimmed[0] == '{'
}

func shouldRetryWechatAccessToken(errCode int) bool {
	return errCode == 40001 || errCode == 40014 || errCode == 42001
}
