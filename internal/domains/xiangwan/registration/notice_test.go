package registration

import (
	"github.com/wzyhn/xiangwanai/internal/domains/xiangwan/activity"
	"testing"
)

func TestNoticeConsentRequiresExactExplicitAgreement(t *testing.T) {
	settings := activity.RegistrationSettings{NoticeText: "携带电脑", NoticeVersion: 3}
	for _, consent := range []*NoticeConsent{nil, {Version: 2, Agreed: true}, {Version: 3, Agreed: false}, {Version: 4, Agreed: true}} {
		if _, e := ValidateNoticeConsent(settings, consent); e == nil {
			t.Fatalf("accepted stale or missing agreement: %+v", consent)
		}
	}
	text, e := ValidateNoticeConsent(settings, &NoticeConsent{Version: 3, Agreed: true})
	if e != nil || text != "携带电脑" {
		t.Fatalf("snapshot=%q err=%v", text, e)
	}
	if text, e := ValidateNoticeConsent(activity.RegistrationSettings{}, nil); e != nil || text != "" {
		t.Fatal("legacy request acquired invented consent")
	}
}
