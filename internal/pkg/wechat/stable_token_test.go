package wechat

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
)

type stableAccountTransport struct {
	t     *testing.T
	calls int
}

func (s *stableAccountTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	s.t.Helper()
	s.calls++
	if req.Method != http.MethodPost || req.URL.Path != "/cgi-bin/stable_token" || req.URL.RawQuery != "" {
		s.t.Fatal("stable token leaked credential query or used the rotating endpoint")
	}
	var body struct {
		GrantType    string `json:"grant_type"`
		AppID        string `json:"appid"`
		Secret       string `json:"secret"`
		ForceRefresh *bool  `json:"force_refresh"`
	}
	if err := json.NewDecoder(req.Body).Decode(&body); err != nil {
		s.t.Fatal(err)
	}
	if body.AppID != "synthetic-shared-app" || body.Secret != "synthetic-secret" || body.GrantType != "client_credential" || body.ForceRefresh == nil || *body.ForceRefresh {
		s.t.Fatal("account client forced a provider-wide token rotation")
	}
	return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(strings.NewReader(`{"access_token":"stable-shared-token","expires_in":7200}`))}, nil
}
func TestUnifiedAccountStableTokenNeverRotatesAnotherHost(t *testing.T) {
	transport := &stableAccountTransport{t: t}
	for range 2 {
		client := NewMiniAppWithStableAccessToken()
		client.httpClient = &http.Client{Transport: transport}
		for _, refresh := range []bool{false, true} {
			token, err := client.getAccessToken(context.Background(), "synthetic-shared-app", "synthetic-secret", refresh)
			if err != nil || token != "stable-shared-token" {
				t.Fatal(token, err)
			}
		}
	}
	if transport.calls != 4 {
		t.Fatal("two independent account hosts did not use stable token recovery")
	}
	if NewMiniApp().stableAccessToken {
		t.Fatal("unrelated legacy clients changed token protocol")
	}
}
