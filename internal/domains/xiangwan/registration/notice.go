package registration

import "github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity"

type NoticeConsent struct {
	Version int64 `json:"version"`
	Agreed  bool  `json:"agreed"`
}

func cloneNoticeConsent(value *NoticeConsent) *NoticeConsent {
	if value == nil {
		return nil
	}
	copy := *value
	return &copy
}

// Legacy submissions retain their original fingerprint. Once an independent
// notice is configured, new registrations require its exact agreed version.
func ValidateNoticeConsent(settings activity.RegistrationSettings, consent *NoticeConsent) (string, error) {
	if consent == nil {
		if settings.NoticeVersion > 0 {
			return "", ErrInvalidRegistrationSubmission
		}
		return "", nil
	}
	if !consent.Agreed || consent.Version != settings.NoticeVersion {
		return "", ErrInvalidRegistrationSubmission
	}
	return settings.EffectiveNoticeText(), nil
}
