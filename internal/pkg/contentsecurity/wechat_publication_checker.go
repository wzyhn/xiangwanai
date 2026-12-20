package contentsecurity

import (
	"context"

	"github.com/wzyhn/xiangwanai/internal/pkg/wechat"
)

type WechatPublicationChecker struct {
	miniApp   *wechat.MiniApp
	appID     string
	appSecret string
}

func NewWechatPublicationChecker(miniApp *wechat.MiniApp, appID, appSecret string) *WechatPublicationChecker {
	return &WechatPublicationChecker{miniApp: miniApp, appID: appID, appSecret: appSecret}
}

func (w *WechatPublicationChecker) CheckText(ctx context.Context, appID, openID, text string, scene int) (Result, error) {
	if w.appID != appID {
		return Result{}, wechat.ErrWorkTextUnavailable
	}
	result, err := w.miniApp.MsgSecCheckPublication(ctx, w.appID, w.appSecret, wechat.MsgSecCheckRequest{
		OpenID: openID, Scene: scene, Version: 2, Content: text,
	})
	if err != nil {
		return Result{}, err
	}
	return Result{Suggest: Suggest(result.Result.Suggest), Label: result.Result.Label, TraceID: result.TraceID}, nil
}
