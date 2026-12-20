package xiangwanapi

import (
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/refund"
	"context"
	"errors"
	"github.com/gin-gonic/gin"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type refundDecoderFixture struct {
	calls int
	raw   string
	err   error
}

func (f *refundDecoderFixture) Decode(_ context.Context, r *http.Request) (refund.VerifiedNotification, error) {
	f.calls++
	b, _ := io.ReadAll(r.Body)
	f.raw = string(b)
	return refund.VerifiedNotification{}, f.err
}

type refundProcessorFixture struct {
	calls int
	err   error
}

func (f *refundProcessorFixture) ProcessVerifiedNotification(context.Context, refund.VerifiedNotification) error {
	f.calls++
	return f.err
}
func TestRefundNotificationBoundsBytesAndAcknowledgesCommit(t *testing.T) {
	gin.SetMode(gin.TestMode)
	for _, tc := range []struct {
		name, body               string
		decodeErr, processErr    error
		status, decodes, commits int
	}{
		{"committed", `{"signed":"refund"}`, nil, nil, 204, 1, 1},
		{"invalid", `{}`, errors.New("invalid signature"), nil, 400, 1, 0},
		{"uncommitted", `{}`, nil, errors.New("database failure"), 503, 1, 1},
		{"too large", strings.Repeat("x", maxWeChatPaymentNotificationBodyBytes+1), nil, nil, 413, 0, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			d := &refundDecoderFixture{err: tc.decodeErr}
			p := &refundProcessorFixture{err: tc.processErr}
			r := gin.New()
			NewWeChatRefundNotificationHandler(d, p).RegisterRoutes(r.Group("/api/v1/xiangwan"))
			q := validPaymentNotificationHTTPRequest(tc.body)
			q.URL.Path = "/api/v1/xiangwan/integrations/wechat-pay/refund-notifications"
			w := httptest.NewRecorder()
			r.ServeHTTP(w, q)
			if w.Code != tc.status || d.calls != tc.decodes || p.calls != tc.commits {
				t.Fatalf("status %d decoder %d processor %d: %s", w.Code, d.calls, p.calls, w.Body.String())
			}
			if tc.decodes > 0 && d.raw != tc.body {
				t.Fatal("decoder did not receive exact bytes")
			}
		})
	}
}
