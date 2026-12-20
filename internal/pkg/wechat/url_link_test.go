package wechat

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestGenerateURLLinkUsesOfficialEndpoint(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status int
		body   string
		ok     bool
	}{
		{"created", http.StatusOK, `{"errcode":0,"errmsg":"ok","url_link":"https://wxaurl.cn/ticket"}`, true},
		{"provider refused", http.StatusOK, `{"errcode":40165,"errmsg":"internal provider detail"}`, false},
		{"provider redirected", http.StatusTemporaryRedirect, `{"errcode":0,"url_link":"https://wxaurl.cn/ticket"}`, false},
		{"ambiguous success", http.StatusOK, `{"errcode":40165,"errcode":0,"url_link":"https://wxaurl.cn/ticket"}`, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := NewMiniApp()
			calls := 0
			m.httpClient.Transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
				calls++
				if req.URL.Host != "api.weixin.qq.com" || req.URL.Scheme != "https" {
					t.Fatal("provider request left the official endpoint")
				}
				status, body := http.StatusOK, `{"access_token":"token&exact","expires_in":7200}`
				header := make(http.Header)
				switch req.URL.Path {
				case "/cgi-bin/token":
					if req.Method != http.MethodGet || req.URL.Query().Get("appid") != "synthetic-app" || req.URL.Query().Get("secret") != "synthetic-secret" {
						t.Fatal("unexpected token request")
					}
				case "/wxa/generate_urllink":
					var in struct {
						URLLinkRequest
						ExpireType *int `json:"expire_type"`
					}
					if req.Method != http.MethodPost || req.URL.Query().Get("access_token") != "token&exact" || json.NewDecoder(req.Body).Decode(&in) != nil ||
						in.Path != "/pages/publish/index" || in.Query != "intent=abcdef" || in.EnvVersion != "release" || in.ExpireTime != 1795600000 ||
						in.ExpireType == nil || *in.ExpireType != 0 {
						t.Fatal("unexpected URL Link request")
					}
					status, body = tc.status, tc.body
					if status == http.StatusTemporaryRedirect {
						header.Set("Location", "https://example.org/redirect")
					}
				default:
					t.Fatalf("unexpected provider path %s", req.URL.Path)
				}
				return &http.Response{StatusCode: status, Header: header, Body: io.NopCloser(strings.NewReader(body))}, nil
			})
			link, err := m.GenerateURLLink(context.Background(), "synthetic-app", "synthetic-secret", URLLinkRequest{
				Path: "/pages/publish/index", Query: "intent=abcdef", EnvVersion: "release", ExpireTime: 1795600000,
			})
			if calls != 2 || (err == nil) != tc.ok || tc.ok && link != "https://wxaurl.cn/ticket" || !tc.ok && (link != "" || err != errURLLinkUnavailable) {
				t.Fatalf("provider gave link %q and error %v after %d calls", link, err, calls)
			}
		})
	}
}
