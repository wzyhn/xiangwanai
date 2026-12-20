package activity

import (
	"encoding/json"
	"errors"
	"strings"
	"unicode"
	"unicode/utf8"
)

// RegistrationSettings is independent of detail blocks. Versions refer to
// notice text only, so changing a group poster never invalidates consent.
type RegistrationSettings struct {
	NoticeText       string `json:"notice_text"`
	NoticeVersion    int64  `json:"notice_version"`
	GroupJoinEnabled bool   `json:"group_join_enabled"`
	GroupJoinHint    string `json:"group_join_hint"`
}

const DefaultRegistrationNotice = "请确认活动时间、地点与报名信息，按时到场并遵守活动安排。取消及退款按已公布的取消政策执行。"
const DefaultGroupJoinHint = "长按识别二维码进群，获取活动通知与参与指引。"

func NormalizeRegistrationSettings(value RegistrationSettings) (RegistrationSettings, error) {
	value.NoticeText = strings.TrimSpace(value.NoticeText)
	value.GroupJoinHint = strings.TrimSpace(value.GroupJoinHint)
	if utf8.RuneCountInString(value.NoticeText) > 4000 || utf8.RuneCountInString(value.GroupJoinHint) > 500 || value.NoticeVersion < 0 {
		return value, errors.New("invalid registration settings")
	}
	for _, text := range []string{value.NoticeText, value.GroupJoinHint} {
		for _, r := range text {
			if unicode.IsControl(r) && r != '\n' && r != '\r' && r != '\t' {
				return value, errors.New("invalid registration settings text")
			}
		}
	}
	return value, nil
}

func DecodeRegistrationSettings(raw []byte) (RegistrationSettings, error) {
	var value RegistrationSettings
	if err := json.Unmarshal(raw, &value); err != nil {
		return value, err
	}
	return NormalizeRegistrationSettings(value)
}

func (value RegistrationSettings) EffectiveNoticeText() string {
	if value.NoticeText == "" {
		return DefaultRegistrationNotice
	}
	return value.NoticeText
}
