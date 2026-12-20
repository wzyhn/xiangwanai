package wechat

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

func fixedTextRequest() MsgSecCheckRequest {
	return MsgSecCheckRequest{OpenID: "owner-openid", Scene: 3, Version: 2, Content: "精确 <text> & 原文\n"}
}

func fixedTextReply(body string, status int) *http.Response {
	return &http.Response{StatusCode: status, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body))}
}

func TestMsgSecCheckOnceBindsCompleteBodyAndCachedApp(t *testing.T) {
	for _, verdict := range []string{"pass", "review", "risky"} {
		t.Run(verdict, func(t *testing.T) {
			calls := 0
			client := &MiniApp{tokens: map[string]cachedAccessToken{"app": {value: "token&exact", expiresAt: time.Now().Add(time.Hour)}}}
			client.httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
				calls++
				if req.Method != http.MethodPost || req.URL.Scheme != "https" || req.URL.Host != "api.weixin.qq.com" || req.URL.Path != "/wxa/msg_sec_check" || req.URL.Query().Get("access_token") != "token&exact" || req.GetBody != nil || req.Header.Get("Idempotency-Key") != "" {
					t.Fatal("wrong single-submit request")
				}
				raw, err := io.ReadAll(req.Body)
				if err != nil {
					t.Fatal(err)
				}
				var captured MsgSecCheckRequest
				if json.Unmarshal(raw, &captured) != nil || captured != fixedTextRequest() || strings.Contains(string(raw), `\u0026`) {
					t.Fatal("exact submitted text changed")
				}
				return fixedTextReply(`{"errcode":0,"errmsg":"ok","result":{"suggest":"`+verdict+`","label":0},"trace_id":"provider-trace-1","detail":[]}`, 200), nil
			})}
			result, err := client.MsgSecCheckOnce(context.Background(), "app", "secret", fixedTextRequest())
			if err != nil || calls != 1 || result.TraceID != "provider-trace-1" || result.Result.Suggest != verdict {
				t.Fatalf("unexpected result: calls=%d err=%v", calls, err)
			}
		})
	}
}

func TestMsgSecCheckPublicationSendsContentLengthWithoutReplay(t *testing.T) {
	calls := 0
	client := &MiniApp{tokens: map[string]cachedAccessToken{"app": {value: "token", expiresAt: time.Now().Add(time.Hour)}}}
	client.httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		calls++
		raw, err := io.ReadAll(req.Body)
		if err != nil {
			t.Fatal(err)
		}
		if req.Method != http.MethodPost || req.URL.Path != "/wxa/msg_sec_check" || req.ContentLength <= 0 ||
			req.ContentLength != int64(len(raw)) || req.GetBody != nil || len(req.TransferEncoding) != 0 {
			t.Fatal("publication check must send the exact encoded byte length with a non-replayable body")
		}
		return fixedTextReply(`{"errcode":0,"result":{"suggest":"pass","label":0},"trace_id":"provider-trace"}`, http.StatusOK), nil
	})}
	result, err := client.MsgSecCheckPublication(context.Background(), "app", "secret", fixedTextRequest())
	if err != nil || calls != 1 || result == nil || result.Result.Suggest != "pass" {
		t.Fatalf("unexpected publication result: calls=%d result=%v err=%v", calls, result, err)
	}
}

func TestMsgSecCheckOnceNeverRetriesOrLeaksUncertainResponses(t *testing.T) {
	cases := []struct {
		name, body string
		status     int
		failure    error
	}{
		{"token_expired", `{"errcode":42001,"errmsg":"secret submitted text"}`, 200, nil},
		{"token_invalid", `{"errcode":40001,"errmsg":"secret submitted text"}`, 200, nil},
		{"transport", "", 0, errors.New("https://host?access_token=private-40001-42001")},
		{"status", `{"errcode":0,"result":{"suggest":"pass","label":0},"trace_id":"trace"}`, 503, nil},
		{"missing_code", `{"result":{"suggest":"pass","label":0},"trace_id":"trace"}`, 200, nil},
		{"missing_trace", `{"errcode":0,"result":{"suggest":"pass","label":0}}`, 200, nil},
		{"missing_label", `{"errcode":0,"result":{"suggest":"pass"},"trace_id":"trace"}`, 200, nil},
		{"wrong_verdict", `{"errcode":0,"result":{"suggest":"approved","label":0},"trace_id":"trace"}`, 200, nil},
		{"duplicate", `{"errcode":1,"errcode":0,"result":{"suggest":"pass","label":0},"trace_id":"trace"}`, 200, nil},
		{"case_alias", `{"ERRCODE":0,"result":{"suggest":"pass","label":0},"trace_id":"trace"}`, 200, nil},
		{"nested_duplicate", `{"errcode":0,"result":{"suggest":"risky","suggest":"pass","label":0},"trace_id":"trace"}`, 200, nil},
		{"unicode_result_alias", `{"errcode":0,"result":{"suggest":"risky","label":1},"reſult":{"suggest":"pass","label":0},"trace_id":"trace"}`, 200, nil},
		{"unicode_suggest_alias", `{"errcode":0,"result":{"suggest":"risky","ſuggeſt":"pass","label":0},"trace_id":"trace"}`, 200, nil},
		{"trailing", `{"errcode":0,"result":{"suggest":"pass","label":0},"trace_id":"trace"}{}`, 200, nil},
		{"invalid_unicode", `{"errcode":0,"result":{"suggest":"pass","label":0},"trace_id":"\ud800"}`, 200, nil},
		{"whitespace", "  \n", 200, nil},
		{"oversized", strings.Repeat(" ", (64<<10)+1), 200, nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			client := &MiniApp{tokens: map[string]cachedAccessToken{"app": {value: "token", expiresAt: time.Now().Add(time.Hour)}}}
			client.httpClient = &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
				calls++
				if tc.failure != nil {
					return nil, tc.failure
				}
				return fixedTextReply(tc.body, tc.status), nil
			})}
			result, err := client.MsgSecCheckOnce(context.Background(), "app", "secret", fixedTextRequest())
			if calls != 1 || result != nil || err != ErrWorkTextUnavailable || strings.Contains(err.Error(), "private") {
				t.Fatalf("calls=%d result=%v err=%v", calls, result, err)
			}
		})
	}
}

func TestMsgSecCheckOnceRedirectAndTokenBounds(t *testing.T) {
	for _, stage := range []string{"token", "moderation"} {
		t.Run(stage, func(t *testing.T) {
			calls, legacyRedirects := 0, 0
			client := &MiniApp{httpClient: &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { legacyRedirects++; return nil }, Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
				calls++
				if req.URL.Host != "api.weixin.qq.com" {
					t.Fatal("credential redirect escaped")
				}
				response := fixedTextReply("", http.StatusTemporaryRedirect)
				response.Header.Set("Location", "https://untrusted.invalid/collect")
				return response, nil
			})}}
			if stage == "moderation" {
				client.tokens = map[string]cachedAccessToken{"app": {value: "token", expiresAt: time.Now().Add(time.Hour)}}
			}
			_, err := client.MsgSecCheckOnce(context.Background(), "app", "secret", fixedTextRequest())
			if err != ErrWorkTextUnavailable || calls != 1 || legacyRedirects != 0 {
				t.Fatalf("calls=%d err=%v", calls, err)
			}
			if client.httpClient.CheckRedirect(nil, nil) != nil || legacyRedirects != 1 {
				t.Fatal("shared client changed")
			}
		})
	}
	for _, body := range []string{
		`{"access_token":"new-token","expires_in":7200}`, // successful token cached, then one POST
		`{"access_token":"new-token","expires_in":-1}`,
		`{"access_token":"new-token","expires_in":9223372036854775807}`,
		`{"access_token":"new-token","expires_in":7200,"errcode":40001}`,
		`{"access_token":"old","access_token":"new-token","expires_in":7200}`,
		`{"acceſs_token":"new-token","expires_in":7200}`,
	} {
		t.Run(body, func(t *testing.T) {
			gets, posts := 0, 0
			client := &MiniApp{httpClient: &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
				if req.Method == http.MethodGet {
					gets++
					if req.URL.Query().Get("appid") != "app" || req.URL.Query().Get("secret") != "secret&exact" {
						t.Fatal("token binding changed")
					}
					return fixedTextReply(body, 200), nil
				}
				posts++
				return fixedTextReply(`{"errcode":0,"result":{"suggest":"pass","label":0},"trace_id":"trace"}`, 200), nil
			})}}
			result, err := client.MsgSecCheckOnce(context.Background(), "app", "secret&exact", fixedTextRequest())
			if body == `{"access_token":"new-token","expires_in":7200}` {
				if err != nil || result == nil || gets != 1 || posts != 1 {
					t.Fatal("valid token failed")
				}
				_, err = client.MsgSecCheckOnce(context.Background(), "app", "secret&exact", fixedTextRequest())
				if err != nil || gets != 1 || posts != 2 {
					t.Fatal("token not cached")
				}
			} else if err == nil || gets != 1 || posts != 0 {
				t.Fatal("invalid token reached POST")
			}
		})
	}
}

func TestMsgSecCheckOnceRejectedTokenOnlyRefreshesForNextIndependentSubmission(t *testing.T) {
	for _, code := range []string{"40001", "42001"} {
		t.Run(code, func(t *testing.T) {
			gets, posts := 0, 0
			client := &MiniApp{tokens: map[string]cachedAccessToken{"app": {value: "rejected-token", expiresAt: time.Now().Add(time.Hour)}}}
			client.httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
				if req.Method == http.MethodGet {
					gets++
					return fixedTextReply(`{"access_token":"fresh-token","expires_in":7200}`, 200), nil
				}
				posts++
				if posts == 1 {
					return fixedTextReply(`{"errcode":`+code+`,"errmsg":"expired"}`, 200), nil
				}
				if req.URL.Query().Get("access_token") != "fresh-token" {
					t.Fatal("next independent request reused rejected token")
				}
				return fixedTextReply(`{"errcode":0,"result":{"suggest":"pass","label":0},"trace_id":"new-trace"}`, 200), nil
			})}
			if result, err := client.MsgSecCheckOnce(context.Background(), "app", "secret", fixedTextRequest()); err != ErrWorkTextUnavailable || result != nil || posts != 1 || gets != 0 {
				t.Fatal("original rejected POST was retried")
			}
			// This explicit second call represents a different durable claimed unit;
			// the WorkReview adapter's Observe never performs this call.
			if result, err := client.MsgSecCheckOnce(context.Background(), "app", "secret", fixedTextRequest()); err != nil || result.TraceID != "new-trace" || posts != 2 || gets != 1 {
				t.Fatal("next independent unit did not refresh once")
			}
		})
	}
}

func TestMsgSecCheckOnceOldOrUntrustedFailureCannotDeleteNewToken(t *testing.T) {
	for _, tc := range []struct {
		name, body string
		status     int
		newer      bool
	}{
		{"concurrent_new_token", `{"errcode":42001}`, 200, true},
		{"bad_status", `{"errcode":42001}`, 503, false},
		{"ambiguous_code", `{"errcode":0,"errcode":42001}`, 200, false},
		{"unicode_code", `{"errcode":42001,"reſult":{}}`, 200, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			client := &MiniApp{tokens: map[string]cachedAccessToken{"app": {value: "original-token", expiresAt: time.Now().Add(time.Hour)}}}
			client.httpClient = &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
				if tc.newer {
					client.mu.Lock()
					client.tokens["app"] = cachedAccessToken{value: "new-token", expiresAt: time.Now().Add(time.Hour)}
					client.mu.Unlock()
				}
				return fixedTextReply(tc.body, tc.status), nil
			})}
			if _, err := client.MsgSecCheckOnce(context.Background(), "app", "secret", fixedTextRequest()); err != ErrWorkTextUnavailable {
				t.Fatal("invalid response became success")
			}
			want := "original-token"
			if tc.newer {
				want = "new-token"
			}
			client.mu.Lock()
			got := client.tokens["app"].value
			client.mu.Unlock()
			if got != want {
				t.Fatal("old or untrusted response deleted current token")
			}
		})
	}
}

func TestMsgSecCheckOnceRejectsBeforeNetworkAndClosesResponses(t *testing.T) {
	calls := 0
	client := &MiniApp{httpClient: &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) { calls++; return nil, errors.New("unexpected") })}}
	for _, modify := range []func(*MsgSecCheckRequest){
		func(in *MsgSecCheckRequest) { in.Scene = 1 }, func(in *MsgSecCheckRequest) { in.Version = 0 }, func(in *MsgSecCheckRequest) { in.Title = "side-input" },
		func(in *MsgSecCheckRequest) { in.Content = strings.Repeat("😀", 1001) }, func(in *MsgSecCheckRequest) { in.Content = "a\x00b" },
		func(in *MsgSecCheckRequest) { in.Content = string([]byte{255}) }, func(in *MsgSecCheckRequest) { in.OpenID = " wrong " },
	} {
		in := fixedTextRequest()
		modify(&in)
		if _, err := client.MsgSecCheckOnce(context.Background(), "app", "secret", in); err == nil {
			t.Fatal("invalid request admitted")
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := client.MsgSecCheckOnce(ctx, "app", "secret", fixedTextRequest()); err == nil {
		t.Fatal("cancel ignored")
	}
	if calls != 0 {
		t.Fatal("invalid request dispatched")
	}
	closed := false
	client.tokens = map[string]cachedAccessToken{"app": {value: "token", expiresAt: time.Now().Add(time.Hour)}}
	client.httpClient.Transport = roundTripFunc(func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Body: &fixedTextFailReader{closed: &closed}}, nil
	})
	if _, err := client.MsgSecCheckOnce(context.Background(), "app", "secret", fixedTextRequest()); err == nil || !closed {
		t.Fatal("read error not closed/rejected")
	}
}

type fixedTextFailReader struct{ closed *bool }

func (*fixedTextFailReader) Read([]byte) (int, error) { return 0, errors.New("private body error") }
func (r *fixedTextFailReader) Close() error           { *r.closed = true; return nil }
