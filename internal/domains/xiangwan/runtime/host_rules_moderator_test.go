package xiangwanruntime

import (
	"context"
	"errors"
	"testing"

	xiangwanapi "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/api"
	"github.com/wzyhn/xiangwanai/internal/pkg/contentsecurity"
	"github.com/wzyhn/xiangwanai/internal/pkg/errx"
	"github.com/google/uuid"
)

func TestHostRulesRequireActorBindingAndVerifiedPass(t *testing.T) {
	for _, suggest := range []contentsecurity.Suggest{contentsecurity.SuggestPass, contentsecurity.SuggestReview, contentsecurity.SuggestRisky} {
		checker := &fakeProfileModerationChecker{result: contentsecurity.Result{Suggest: suggest, TraceID: "trace-rules", Label: 100}}
		actor := uuid.New()
		moderate := newHostRulesModerator(checker, func(_ context.Context, id uuid.UUID, app string) (string, error) {
			if id != actor || app != testRuntimeAppID {
				t.Fatal("wrong trusted identity")
			}
			return "bound-owner", nil
		}, testRuntimeAppID)
		err := moderate(context.Background(), actor, "发布规则")
		if (err == nil) != (suggest == contentsecurity.SuggestPass) {
			t.Fatalf("unexpected publication verdict: %s", suggest)
		}
	}
	checker := &fakeProfileModerationChecker{result: contentsecurity.Result{Suggest: contentsecurity.SuggestPass, TraceID: "trace"}}
	moderate := newHostRulesModerator(checker, func(context.Context, uuid.UUID, string) (string, error) { return "", errors.New("unbound") }, testRuntimeAppID)
	if moderate(context.Background(), uuid.New(), "rules") == nil || checker.openID != "" {
		t.Fatal("unbound administrator was allowed")
	}
}

func TestHostRulesDistinguishBindingReviewAndProviderFailure(t *testing.T) {
	for _, tc := range []struct {
		name       string
		binding    string
		resolveErr error
		result     contentsecurity.Result
		checkErr   error
		code       errx.Code
		message    string
	}{
		{name: "binding", code: errx.CodeBadRequest, message: xiangwanapi.HostRulesIdentityCustomerMessage},
		{name: "review", binding: "owner", result: contentsecurity.Result{Suggest: contentsecurity.SuggestReview, TraceID: "trace-review", Label: 100}, code: errx.CodeBadRequest, message: xiangwanapi.HostRulesReviewCustomerMessage},
		{name: "transport", binding: "owner", checkErr: errors.New("private-secret-openid"), code: errx.CodeXiangwanAdminUnavailable},
		{name: "database", resolveErr: errors.New("database temporarily unavailable"), code: errx.CodeXiangwanAdminUnavailable},
	} {
		t.Run(tc.name, func(t *testing.T) {
			checker := &fakeProfileModerationChecker{result: tc.result, err: tc.checkErr}
			moderate := newHostRulesModerator(checker, func(context.Context, uuid.UUID, string) (string, error) { return tc.binding, tc.resolveErr }, testRuntimeAppID)
			err := moderate(context.Background(), uuid.New(), "规则")
			var typed *errx.Error
			if !errors.As(err, &typed) || typed.Code != tc.code || (tc.message != "" && typed.Message != tc.message) {
				t.Fatalf("unexpected failure classification: %v", err)
			}
		})
	}
}
