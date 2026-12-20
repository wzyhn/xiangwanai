package xiangwanapi

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/consumerprofile"
	consumerprofilepostgres "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/consumerprofile/postgres"
	"github.com/wzyhn/xiangwanai/internal/pkg/contentsecurity"
	"github.com/google/uuid"
)

var (
	ErrNicknameRejected              = errors.New("nickname rejected by content security")
	ErrNicknameModerationUnavailable = errors.New("nickname moderation unavailable")
	ErrNicknameIdentityUnavailable   = errors.New("nickname moderation identity unavailable")
	ErrNicknameReviewRequired        = errors.New("nickname requires further review")
)

const (
	NicknameReviewCustomerMessage    = "昵称需进一步检查，请修改后重新提交；原昵称仍保留"
	NicknameIdentityCustomerMessage  = "微信身份暂不可确认，请重新登录小程序后再修改昵称"
	HostRulesIdentityCustomerMessage = "操作账号尚未关联本小程序的微信身份，暂不能发布规则，请先完成账号关联"
	HostRulesReviewCustomerMessage   = "规则内容需进一步检查，请修改后重新发布；原规则仍保留"
	HostRulesRejectedCustomerMessage = "规则内容未通过安全检查，请修改后重试"
)

// ConsumerNicknameModerator screens a requested nickname before the identity
// writer replaces the currently approved value.
type ConsumerNicknameModerator interface {
	CheckNickname(context.Context, uuid.UUID, string) error
}

// WechatNicknameModerator adapts the shared WeChat text checker to the
// Xiangwan profile route. Any missing identity, provider error, or malformed
// verdict fails closed so the previously approved nickname remains intact.
type WechatNicknameModerator struct {
	checker        contentsecurity.Checker
	openIDResolver func(context.Context, uuid.UUID, string) (string, error)
	appID          string
}

func NewWechatNicknameModerator(
	checker contentsecurity.Checker,
	openIDResolver func(context.Context, uuid.UUID, string) (string, error),
	appID string,
) *WechatNicknameModerator {
	return &WechatNicknameModerator{
		checker: checker, openIDResolver: openIDResolver, appID: strings.TrimSpace(appID),
	}
}

func (moderator *WechatNicknameModerator) CheckNickname(
	ctx context.Context,
	principalID uuid.UUID,
	nickname string,
) error {
	if moderator == nil || moderator.checker == nil || moderator.openIDResolver == nil ||
		ctx == nil || principalID == uuid.Nil || moderator.appID == "" {
		return ErrNicknameModerationUnavailable
	}
	openID, err := moderator.openIDResolver(ctx, principalID, moderator.appID)
	if errors.Is(err, consumerprofilepostgres.ErrProviderIdentityUnavailable) || (err == nil && strings.TrimSpace(openID) == "") {
		return ErrNicknameIdentityUnavailable
	}
	if err != nil {
		return ErrNicknameModerationUnavailable
	}
	result, err := moderator.checker.CheckText(ctx, moderator.appID, openID, nickname, 1)
	if err != nil {
		return ErrNicknameModerationUnavailable
	}
	switch result.Suggest {
	case contentsecurity.SuggestPass:
		if _, err := consumerprofile.NewWeChatModerationOutcome(
			string(result.Suggest), result.Label, result.TraceID, time.Now(),
		); err != nil {
			return ErrNicknameModerationUnavailable
		}
		return nil
	case contentsecurity.SuggestRisky:
		return ErrNicknameRejected
	case contentsecurity.SuggestReview:
		if _, err := consumerprofile.NewWeChatModerationOutcome(
			string(result.Suggest), result.Label, result.TraceID, time.Now(),
		); err != nil {
			return ErrNicknameModerationUnavailable
		}
		return ErrNicknameReviewRequired
	default:
		return ErrNicknameModerationUnavailable
	}
}
