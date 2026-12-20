package contentsecurity

import (
	"context"
	"testing"

	"github.com/wzyhn/xiangwanai/internal/pkg/wechat"
)

func TestFixedWorkTextCheckerRejectsMissingOrDifferentAppBeforeNetwork(t *testing.T) {
	if _, err := NewFixedWorkTextChecker(nil, "app", "secret"); err != ErrFixedWorkTextUnavailable {
		t.Fatal("nil client accepted")
	}
	checker, err := NewFixedWorkTextChecker(wechat.NewMiniApp(), "app", "secret")
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		app   string
		scene int
	}{{"other", 3}, {"app", 1}, {"app", 0}} {
		if _, err := checker.CheckText(context.Background(), tc.app, "openid", "text", tc.scene); err != ErrFixedWorkTextUnavailable {
			t.Fatal("wrong scope admitted")
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err = checker.CheckText(ctx, "app", "openid", "text", 3); err != ErrFixedWorkTextUnavailable {
		t.Fatal("canceled request admitted")
	}
	var typedNil *FixedWorkTextChecker
	if _, err = typedNil.CheckText(context.Background(), "app", "openid", "text", 3); err != ErrFixedWorkTextUnavailable {
		t.Fatal("nil checker admitted")
	}
}
