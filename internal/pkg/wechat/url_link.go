package wechat

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
)

var errURLLinkUnavailable = errors.New("wechat: URL Link unavailable")

// URLLinkRequest targets a released mini-program page with an absolute expiry.
type URLLinkRequest struct {
	Path       string `json:"path"`
	Query      string `json:"query"`
	EnvVersion string `json:"env_version"`
	ExpireTime int64  `json:"expire_time"`
}

// GenerateURLLink generates one official WeChat URL Link for a mini-program.
func (m *MiniApp) GenerateURLLink(ctx context.Context, appID, secret string, in URLLinkRequest) (string, error) {
	ctx = ensureCtx(ctx)
	client := *m.httpClient
	client.CheckRedirect = rejectWechatRedirect
	client.Jar = nil
	token, err := m.strictAccessToken(ctx, &client, appID, secret)
	if err != nil {
		return "", errURLLinkUnavailable
	}
	payload, err := json.Marshal(struct {
		URLLinkRequest
		ExpireType int `json:"expire_type"`
	}{URLLinkRequest: in})
	if err != nil {
		return "", errURLLinkUnavailable
	}
	endpoint := url.URL{Scheme: "https", Host: "api.weixin.qq.com", Path: "/wxa/generate_urllink"}
	endpoint.RawQuery = url.Values{"access_token": {token}}.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint.String(), bytes.NewReader(payload))
	if err != nil {
		return "", errURLLinkUnavailable
	}
	req.Header.Set("Content-Type", "application/json")
	applyRequestIDHeader(req)
	raw, err := workTextResponse(&client, req)
	if err != nil {
		return "", errURLLinkUnavailable
	}
	var result struct {
		ErrCode *int   `json:"errcode"`
		Link    string `json:"url_link"`
	}
	if workTextDecode(raw, &result) != nil || result.ErrCode == nil {
		return "", errURLLinkUnavailable
	}
	if shouldRetryWechatAccessToken(*result.ErrCode) {
		m.invalidateAccessToken(appID, token)
	}
	if *result.ErrCode != 0 || result.Link == "" {
		return "", errURLLinkUnavailable
	}
	return result.Link, nil
}
