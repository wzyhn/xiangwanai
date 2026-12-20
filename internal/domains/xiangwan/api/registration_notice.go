package xiangwanapi

import "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity"

type PublicRegistrationNotice struct {
	Version int64  `json:"version"`
	Text    string `json:"text"`
}

func projectRegistrationNotice(settings *activity.RegistrationSettings) *PublicRegistrationNotice {
	if settings == nil || settings.NoticeVersion == 0 {
		return nil
	}
	return &PublicRegistrationNotice{Version: settings.NoticeVersion, Text: settings.EffectiveNoticeText()}
}
