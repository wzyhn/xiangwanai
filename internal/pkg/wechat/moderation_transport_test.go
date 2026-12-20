package wechat

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestStableAccessTokenDoesNotForceProviderRefresh(t *testing.T) {
	client := NewMiniAppWithStableAccessToken()
	calls := 0
	client.httpClient.Transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
		calls++
		var body map[string]any
		if err := json.NewDecoder(req.Body).Decode(&body); err != nil {
			t.Fatal(err)
		}
		if req.Method != "POST" || req.URL.Path != "/cgi-bin/stable_token" || req.URL.RawQuery != "" ||
			body["force_refresh"] != false || body["appid"] != "app" || body["secret"] != "secret" || body["grant_type"] != "client_credential" {
			t.Fatal("stable credential request changed")
		}
		return moderationTestResponse(200, `{"access_token":"stable","expires_in":10}`), nil
	})
	before := time.Now()
	for _, refresh := range []bool{false, false, true} {
		if token, err := client.getAccessToken(context.Background(), "app", "secret", refresh); err != nil || token != "stable" {
			t.Fatalf("token error: %v", err)
		}
	}
	if calls != 2 {
		t.Fatalf("calls=%d", calls)
	}
	if client.tokens["app"].expiresAt.After(before.Add(10 * time.Second)) {
		t.Fatal("cache outlives provider credential")
	}
}

func TestModerationTokenErrorsUseCodesAndOneRetry(t *testing.T) {
	for _, code := range []int{40001, 40014, 42001} {
		t.Run(strconv.Itoa(code), func(t *testing.T) {
			client := NewMiniAppWithStableAccessToken()
			tokens, checks := 0, 0
			client.httpClient.Transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
				if req.URL.Path == "/cgi-bin/stable_token" {
					tokens++
					return moderationTestResponse(200, `{"access_token":"token-`+strings.Repeat("x", tokens)+`","expires_in":7200}`), nil
				}
				checks++
				body, _ := json.Marshal(map[string]any{"errcode": code, "errmsg": "private-secret-openid-content"})
				return moderationTestResponse(200, string(body)), nil
			})
			_, err := client.MsgSecCheck(context.Background(), "app", "secret", MsgSecCheckRequest{OpenID: "owner", Content: "private"})
			actual, ok := APIErrorCode(err)
			if !ok || actual != code || tokens != 2 || checks != 2 || strings.Contains(err.Error(), "private-") {
				t.Fatalf("unsafe or unbounded retry: tokens=%d checks=%d error=%v", tokens, checks, err)
			}
		})
	}
	if shouldRetryWechatAccessTokenErr(errors.New("transport endpoint echoed 40001")) {
		t.Fatal("untyped error triggered refresh")
	}
}

func TestModerationTransportDoesNotLeakCredentialsOrAcceptMissingImageVerdict(t *testing.T) {
	client := NewMiniApp()
	client.httpClient.Transport = roundTripFunc(func(*http.Request) (*http.Response, error) { return nil, errors.New("transport unavailable") })
	_, err := client.getAccessToken(context.Background(), "app", "secret-marker", false)
	if err == nil || strings.Contains(err.Error(), "secret-marker") {
		t.Fatal("token transport error leaks credentials")
	}
	_, err = client.doAccessTokenJSONRequest(context.Background(), "token-marker", "/wxa/msg_sec_check", MsgSecCheckRequest{})
	if err == nil || strings.Contains(err.Error(), "token-marker") {
		t.Fatal("moderation transport error leaks credentials")
	}
	for _, body := range []string{`{}`, `null`, `{"errcode":null}`} {
		client.httpClient.Transport = roundTripFunc(func(*http.Request) (*http.Response, error) { return moderationTestResponse(200, body), nil })
		if _, err := client.doImgSecCheckRequest(context.Background(), "token", []byte("image"), "avatar.jpg"); err == nil {
			t.Fatal("missing image verdict passed")
		}
	}
	client.httpClient.Transport = roundTripFunc(func(*http.Request) (*http.Response, error) { return moderationTestResponse(503, `{"errcode":0}`), nil })
	if _, err := client.doImgSecCheckRequest(context.Background(), "token", []byte("image"), "avatar.jpg"); err == nil {
		t.Fatal("HTTP failure passed")
	}
}

func moderationTestResponse(status int, body string) *http.Response {
	return &http.Response{StatusCode: status, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body))}
}

func TestTextModerationRequiresExplicitEvidence(t *testing.T) {
	for _, body := range []string{`{}`, `{"errcode":0,"result":{"suggest":"pass"},"trace_id":"trace"}`, `{"errcode":0,"result":{"suggest":"pass","label":100}}`} {
		client := NewMiniApp()
		client.tokens["app"] = cachedAccessToken{value: "token", expiresAt: time.Now().Add(time.Hour)}
		client.httpClient.Transport = roundTripFunc(func(*http.Request) (*http.Response, error) { return moderationTestResponse(200, body), nil })
		if _, err := client.MsgSecCheck(context.Background(), "app", "secret", MsgSecCheckRequest{}); err == nil {
			t.Fatal("incomplete text verdict passed")
		}
	}
}
