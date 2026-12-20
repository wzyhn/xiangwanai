package xiangwanruntime

import (
	"context"
	"errors"
	"time"

	xiangwanapi "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/api"
	"github.com/wzyhn/xiangwanai/internal/pkg/contentsecurity"
	"github.com/wzyhn/xiangwanai/internal/pkg/errx"
	"github.com/google/uuid"
)

func newHostRulesModerator(checker contentsecurity.Checker,
	resolve func(context.Context, uuid.UUID, string) (string, error), appID string,
) func(context.Context, uuid.UUID, string) error {
	moderator := xiangwanapi.NewWechatNicknameModerator(checker, resolve, appID)
	return func(ctx context.Context, actor uuid.UUID, text string) error {
		ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
		defer cancel()
		// At most 1000 runes keeps even astral Unicode below WeChat's 2000
		// UTF-16-unit text limit. All chunks must pass before publication.
		remaining := []rune(text)
		for len(remaining) > 0 {
			end := min(1000, len(remaining))
			err := moderator.CheckNickname(ctx, actor, string(remaining[:end]))
			if errors.Is(err, xiangwanapi.ErrNicknameRejected) {
				return errx.NewBadRequest(xiangwanapi.HostRulesRejectedCustomerMessage)
			}
			if errors.Is(err, xiangwanapi.ErrNicknameIdentityUnavailable) {
				return errx.NewBadRequest(xiangwanapi.HostRulesIdentityCustomerMessage)
			}
			if errors.Is(err, xiangwanapi.ErrNicknameReviewRequired) {
				return errx.NewBadRequest(xiangwanapi.HostRulesReviewCustomerMessage)
			}
			if err != nil {
				return errx.New(errx.CodeXiangwanAdminUnavailable, "规则安全检查暂不可用，请稍后重试；原规则仍保留")
			}
			remaining = remaining[end:]
		}
		return nil
	}
}
