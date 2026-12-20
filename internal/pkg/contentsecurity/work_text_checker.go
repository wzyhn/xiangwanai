package contentsecurity

import (
	"context"
	"errors"
	"strings"

	"github.com/wzyhn/xiangwanai/internal/pkg/wechat"
)

var ErrFixedWorkTextUnavailable = errors.New("contentsecurity: fixed work text review unavailable")

// FixedWorkTextChecker is an opt-in app-bound single-submit Checker. Existing
// legacy Checker and EnforceText behavior is unchanged. Fixed-work publication
// consumes its actual trace via moderation.WorkReviewProvider and fails closed.
type FixedWorkTextChecker struct {
	miniApp *wechat.MiniApp
	appID   string
	secret  string
}

func NewFixedWorkTextChecker(client *wechat.MiniApp, appID, secret string) (*FixedWorkTextChecker, error) {
	if client == nil || !fixedWorkCredential(appID, 128) || !fixedWorkCredential(secret, 256) {
		return nil, ErrFixedWorkTextUnavailable
	}
	return &FixedWorkTextChecker{miniApp: client, appID: appID, secret: secret}, nil
}

// BoundAppID exposes only the immutable nonsecret app binding, so the fixed
// work adapter cannot accidentally pair this checker with another app resolver.
func (c *FixedWorkTextChecker) BoundAppID() string {
	if c == nil || c.miniApp == nil {
		return ""
	}
	return c.appID
}

func fixedWorkCredential(value string, maximum int) bool {
	return len(value) > 0 && len(value) <= maximum && strings.IndexFunc(value, func(r rune) bool { return r < 33 || r > 126 }) < 0
}

func (c *FixedWorkTextChecker) CheckText(ctx context.Context, appID, openID, text string, scene int) (Result, error) {
	if c == nil || appID != c.appID || scene != 3 {
		return Result{}, ErrFixedWorkTextUnavailable
	}
	result, err := c.miniApp.MsgSecCheckOnce(ctx, c.appID, c.secret, wechat.MsgSecCheckRequest{OpenID: openID, Scene: 3, Version: 2, Content: text})
	if err != nil || result == nil {
		return Result{}, ErrFixedWorkTextUnavailable
	}
	return Result{Suggest: Suggest(result.Result.Suggest), Label: result.Result.Label, TraceID: result.TraceID}, nil
}
